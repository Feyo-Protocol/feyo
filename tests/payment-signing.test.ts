import { ScopulyAdapter } from "../src/wallet/scopuly-adapter";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { createPaymentIntent } from "../src/lib/payments/intent";
import { buildUnsignedTestnetPaymentPreview, confirmUnsignedPaymentReview } from "../src/lib/stellar/payment-preview";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import { readTestnetSourceSequence } from "../src/lib/stellar/source-sequence";
import { FreighterAdapter } from "../src/wallet/freighter-adapter";
import type { FreighterProviderApi } from "../src/wallet/types";

const signer = Keypair.random(); // Ephemeral fixture; no real wallet or funded account.
const source = signer.publicKey();
const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const alternate = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const issuer = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const now = new Date("2026-12-02T12:00:00.000Z");

function horizon(sequence = "10"): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) {
      return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence, subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`) {
      return new Response(JSON.stringify({ account_id: destination, balances: [] }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/fee_stats`) {
      return new Response(JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`) {
      return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5_000_000 }] } }), { status: 200 });
    }
    throw new Error(`Unexpected Horizon URL ${url}`);
  }) as typeof fetch;
}

async function reviewed() {
  const intent = createPaymentIntent({ intentId: "pi_signing01", idempotencyKey: "signing-test-key-01", createdAt: "2026-12-02T11:59:00.000Z", destination, amount: "1.0000001", asset: { type: "native", code: "XLM" }, network: "testnet" });
  assert.ok(intent.ok, JSON.stringify(!intent.ok && intent.issues));
  const built = await buildUnsignedTestnetPaymentPreview(source, intent.intent, { fetchImpl: horizon(), now: () => now });
  assert.ok(built.ok, JSON.stringify(!built.ok && built.error));
  const result = confirmUnsignedPaymentReview(built.preview, { acknowledged: true, now: () => now });
  assert.ok(result.ok);
  return result.review;
}

function wallet(overrides: Partial<FreighterProviderApi> = {}) {
  let signCalls = 0;
  const provider: FreighterProviderApi = {
    isConnected: async () => ({ isConnected: true }),
    requestAccess: async () => ({ address: source }),
    getAddress: async () => ({ address: source }),
    getNetwork: async () => ({ network: "TESTNET", networkPassphrase: STELLAR_TESTNET_PASSPHRASE }),
    getNetworkDetails: async () => ({ network: "TESTNET", networkPassphrase: STELLAR_TESTNET_PASSPHRASE }),
    signTransaction: async (xdr, options) => {
      signCalls++;
      assert.deepEqual(options, { networkPassphrase: STELLAR_TESTNET_PASSPHRASE, address: source });
      const tx = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
      assert.ok(tx instanceof Transaction);
      tx.sign(signer);
      return { signedTxXdr: tx.toXDR(), signerAddress: source };
    },
    ...overrides,
  };
  return { adapter: new FreighterAdapter(provider), getSignCalls: () => signCalls };
}

test("signing requires a deliberate approval and an unmodified in-process review", async () => {
  const review = await reviewed();
  const { adapter, getSignCalls } = wallet();
  await adapter.connect();
  assert.equal((await adapter.signReviewedPayment(review, { fetchImpl: horizon(), now: () => now })).ok, false);
  const copied = { ...review };
  const copiedResult = await adapter.signReviewedPayment(copied, { approved: true, fetchImpl: horizon(), now: () => now });
  assert.equal(!copiedResult.ok && copiedResult.code, "not_reviewed");
  assert.equal(Object.isFrozen(review.preview), true);
  assert.equal(getSignCalls(), 0);
});

test("approved signing passes exact Testnet context and returns a signed, unsubmitted envelope", async () => {
  const review = await reviewed();
  const { adapter, getSignCalls } = wallet();
  await adapter.connect();
  const result = await adapter.signReviewedPayment(review, { approved: true, fetchImpl: horizon(), now: () => now });
  assert.ok(result.ok, JSON.stringify(!result.ok && result));
  assert.equal(getSignCalls(), 1);
  assert.equal(result.submitted, false);
  const signed = TransactionBuilder.fromXDR(result.signedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(signed instanceof Transaction);
  assert.equal(signed.signatures.length, 1);
});

test("issued-asset signing retains the exact issuer through the wallet approval boundary", async () => {
  const asset = { type: "issued" as const, code: "TUSD", issuer };
  const intent = createPaymentIntent({ intentId: "pi_issuedsign01", idempotencyKey: "issued-signing-key-01", createdAt: now.toISOString(),
    destination, amount: "1", asset, network: "testnet" });
  assert.ok(intent.ok);
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(`/accounts/${source}`)) return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [
      { asset_type: "native", balance: "100", selling_liabilities: "0" },
      { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "10", limit: "100", is_authorized: true },
    ] }));
    if (url.endsWith(`/accounts/${destination}`)) return new Response(JSON.stringify({ account_id: destination, balances: [
      { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "0", limit: "100", is_authorized: true },
    ] }));
    if (url.endsWith("/fee_stats")) return new Response(JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }));
    if (url.endsWith("/ledgers?order=desc&limit=1")) return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5_000_000 }] } }));
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
  const built = await buildUnsignedTestnetPaymentPreview(source, intent.intent, { fetchImpl, now: () => now });
  assert.ok(built.ok, JSON.stringify(!built.ok && built.error));
  const reviewed = confirmUnsignedPaymentReview(built.preview, { acknowledged: true, now: () => now });
  assert.ok(reviewed.ok);
  const { adapter, getSignCalls } = wallet();
  await adapter.connect();
  const signed = await adapter.signReviewedPayment(reviewed.review, { approved: true, fetchImpl, now: () => now });
  assert.ok(signed.ok, JSON.stringify(!signed.ok && signed));
  assert.equal(getSignCalls(), 1);
  const decoded = TransactionBuilder.fromXDR(signed.signedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(decoded instanceof Transaction);
  const operation = decoded.operations[0];
  assert.equal(operation.type, "payment");
  if (operation.type === "payment") {
    assert.equal(operation.asset.getCode(), "TUSD");
    assert.equal(operation.asset.getIssuer(), issuer);
  }
});

test("signing stops before the wallet prompt on stale sequence, expiry, account or network changes", async () => {
  const review = await reviewed();
  const { adapter, getSignCalls } = wallet();
  await adapter.connect();
  const stale = await adapter.signReviewedPayment(review, { approved: true, fetchImpl: horizon("11"), now: () => now });
  assert.equal(!stale.ok && stale.code, "sequence_changed");
  const expired = await adapter.signReviewedPayment(review, { approved: true, fetchImpl: horizon(), now: () => new Date(now.getTime() + 301_000) });
  assert.equal(!expired.ok && expired.code, "stale_preview");
  assert.equal(getSignCalls(), 0);

  const wrongAccount = wallet({ getAddress: async () => ({ address: alternate }) });
  await wrongAccount.adapter.connect();
  const changed = await wrongAccount.adapter.signReviewedPayment(await reviewed(), { approved: true, fetchImpl: horizon(), now: () => now });
  assert.equal(!changed.ok && changed.code, "account_changed");
  assert.equal(wrongAccount.getSignCalls(), 0);

  let activePassphrase = STELLAR_TESTNET_PASSPHRASE;
  const wrongNetwork = wallet({ getNetworkDetails: async () => ({ network: activePassphrase === STELLAR_TESTNET_PASSPHRASE ? "TESTNET" : "PUBLIC", networkPassphrase: activePassphrase }) });
  await wrongNetwork.adapter.connect();
  activePassphrase = "Public Global Stellar Network ; September 2015";
  const rejected = await wrongNetwork.adapter.signReviewedPayment(await reviewed(), { approved: true, fetchImpl: horizon(), now: () => now });
  assert.equal(!rejected.ok && rejected.code, "wrong_network");
  assert.equal(wrongNetwork.getSignCalls(), 0);

  let extensionPresent = true;
  const removed = wallet({ isConnected: async () => ({ isConnected: extensionPresent }) });
  await removed.adapter.connect();
  extensionPresent = false;
  const absent = await removed.adapter.signReviewedPayment(await reviewed(), { approved: true, fetchImpl: horizon(), now: () => now });
  assert.equal(!absent.ok && absent.code, "wallet_unavailable");
  assert.equal(removed.getSignCalls(), 0);
});

test("missing signing API, rejected prompt, altered envelope and cancellation fail closed", async () => {
  const review = await reviewed();
  const missing = wallet({ signTransaction: undefined });
  await missing.adapter.connect();
  const unavailable = await missing.adapter.signReviewedPayment(review, { approved: true, fetchImpl: horizon(), now: () => now });
  assert.equal(!unavailable.ok && unavailable.code, "wallet_unavailable");

  const denied = wallet({ signTransaction: async () => ({ signedTxXdr: "", signerAddress: "", error: { code: -4, message: "rejected" } }) });
  await denied.adapter.connect();
  const rejected = await denied.adapter.signReviewedPayment(await reviewed(), { approved: true, fetchImpl: horizon(), now: () => now });
  assert.equal(!rejected.ok && rejected.code, "user_rejected");

  const altered = wallet({ signTransaction: async (xdr) => {
    const tx = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
    assert.ok(tx instanceof Transaction);
    tx.sign(Keypair.random());
    return { signedTxXdr: tx.toXDR(), signerAddress: source };
  } });
  await altered.adapter.connect();
  const invalid = await altered.adapter.signReviewedPayment(await reviewed(), { approved: true, fetchImpl: horizon(), now: () => now });
  assert.equal(!invalid.ok && invalid.code, "invalid_signature");

  const changedPayment = wallet({ signTransaction: async (xdr) => {
    const original = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
    assert.ok(original instanceof Transaction);
    assert.ok(original.timeBounds);
    const tx = new TransactionBuilder(new Account(source, "10"), {
      fee: original.fee,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      timebounds: { minTime: Number(original.timeBounds.minTime), maxTime: Number(original.timeBounds.maxTime) },
    }).addOperation(Operation.payment({ destination: alternate, asset: Asset.native(), amount: "1.0000001" })).build();
    tx.sign(signer);
    return { signedTxXdr: tx.toXDR(), signerAddress: source };
  } });
  await changedPayment.adapter.connect();
  const changedBody = await changedPayment.adapter.signReviewedPayment(await reviewed(), { approved: true, fetchImpl: horizon(), now: () => now });
  assert.equal(!changedBody.ok && changedBody.code, "invalid_signature");

  const cancelled = wallet();
  await cancelled.adapter.connect();
  const controller = new AbortController();
  controller.abort();
  const result = await cancelled.adapter.signReviewedPayment(await reviewed(), { approved: true, fetchImpl: horizon(), now: () => now, signal: controller.signal });
  assert.equal(!result.ok && result.code, "cancelled");
  assert.equal(cancelled.getSignCalls(), 0);
});

test("a sequence change during the wallet prompt discards the returned signature", async () => {
  let sequence = "10";
  const changing = wallet({ signTransaction: async (xdr) => {
    sequence = "11";
    const tx = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
    assert.ok(tx instanceof Transaction);
    tx.sign(signer);
    return { signedTxXdr: tx.toXDR(), signerAddress: source };
  } });
  await changing.adapter.connect();
  const result = await changing.adapter.signReviewedPayment(await reviewed(), {
    approved: true,
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence }), { status: 200 });
      return horizon()(input, init);
    }) as typeof fetch,
    now: () => now,
  });
  assert.equal(!result.ok && result.code, "sequence_changed");
});

test("cancellation resolves while the wallet prompt is still pending", async () => {
  const pending = wallet({ signTransaction: async () => new Promise<never>(() => undefined) });
  await pending.adapter.connect();
  const controller = new AbortController();
  const resultPromise = pending.adapter.signReviewedPayment(await reviewed(), { approved: true, fetchImpl: horizon(), now: () => now, signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  const result = await resultPromise;
  assert.equal(!result.ok && result.code, "cancelled");
});

test("source sequence read fails closed on malformed evidence and an ignored abort", async () => {
  const wrongAccount = await readTestnetSourceSequence(source, { fetchImpl: (async () => new Response(JSON.stringify({ account_id: destination, sequence: "10" }), { status: 200 })) as typeof fetch });
  assert.equal(!wrongAccount.ok && wrongAccount.code, "unavailable");
  const hanging = await readTestnetSourceSequence(source, { fetchImpl: (() => new Promise<Response>(() => undefined)) as typeof fetch, timeoutMs: 5 });
  assert.equal(!hanging.ok && hanging.code, "unavailable");
  let requested = false;
  const invalid = await readTestnetSourceSequence("not-a-key", { fetchImpl: (async () => { requested = true; throw new Error("unexpected"); }) as typeof fetch });
  assert.equal(!invalid.ok && invalid.code, "invalid_source");
  assert.equal(requested, false);
});

for (const name of ["Freighter", "Scopuly"] as const) {
  test(name + " requires the current account, exact passphrase and unchanged approved transaction", async () => {
    let address = source;
    let networkPassphrase = STELLAR_TESTNET_PASSPHRASE as string;
    let mode = "accept";
    let prompts = 0;
    const provider = {
      isScopuly: true,
      isConnected: async () => ({ isConnected: true }),
      requestAccess: async () => ({ address: source }),
      getAddress: async () => ({ address }),
      getNetwork: async () => ({ network: "TESTNET", networkPassphrase }),
      signTransaction: async (xdr: string) => {
        prompts++;
        if (mode === "throw_decline") throw { code: -4, message: "declined" };
        if (mode === "decline") return { signedTxXdr: "", signerAddress: "", error: { code: -4, message: "declined" } };
        const tx = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
        assert.ok(tx instanceof Transaction);
        const signed = mode === "alter"
          ? new TransactionBuilder(new Account(source, "10"), {
              fee: tx.fee, networkPassphrase: STELLAR_TESTNET_PASSPHRASE, timebounds: tx.timeBounds,
            }).addOperation(Operation.payment({ destination: alternate, asset: Asset.native(), amount: "2" })).build()
          : tx;
        signed.sign(signer);
        return { signedTxXdr: signed.toXDR(), signerAddress: source };
      },
    };
    const adapter = name === "Freighter" ? new FreighterAdapter(provider) : new ScopulyAdapter(() => provider);
    assert.equal(await adapter.available(), true);
    networkPassphrase = "";
    assert.equal((await adapter.connect()).status, "error");
    networkPassphrase = STELLAR_TESTNET_PASSPHRASE;
    assert.equal((await adapter.connect()).status, "connected");
    const review = await reviewed();
    const sign = () => adapter.signReviewedPayment(review, { approved: true, fetchImpl: horizon(), now: () => now });
    address = alternate;
    const wrongAccount = await sign();
    assert.equal(!wrongAccount.ok && wrongAccount.code, "account_changed");
    address = source;
    networkPassphrase = "test";
    const wrongNetwork = await sign();
    assert.equal(!wrongNetwork.ok && wrongNetwork.code, "wrong_network");
    assert.equal(prompts, 0);
    networkPassphrase = STELLAR_TESTNET_PASSPHRASE;
    mode = "decline";
    const rejected = await sign();
    assert.equal(!rejected.ok && rejected.code, "user_rejected");
    if (name === "Scopuly") {
      mode = "throw_decline";
      const rejectedPromise = await sign();
      assert.equal(!rejectedPromise.ok && rejectedPromise.code, "user_rejected");
    }
    mode = "alter";
    const altered = await sign();
    assert.equal(!altered.ok && altered.code, "invalid_signature");
    mode = "accept";
    assert.ok((await sign()).ok);
    adapter.disconnect();
    assert.equal(await adapter.confirmActiveTestnetAccount(source), false);
  });
}
