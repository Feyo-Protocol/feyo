import assert from "node:assert/strict";
import { test } from "node:test";
import { Asset, Keypair, StrKey, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { createTestnetPaymentRequest, parsePaymentRequestFragment, paymentRequestFragment } from "../src/lib/payments/request";
import { validContacts } from "../src/lib/payments/contacts";
import { createPaymentIntent } from "../src/lib/payments/intent";
import { createVerifiedTestnetReceipt } from "../src/lib/payments/receipt";
import { parseStellarDestination } from "../src/lib/stellar/address";
import { buildUnsignedTestnetPaymentPreview, confirmUnsignedPaymentReview, decodeUnsignedTestnetPaymentXdr } from "../src/lib/stellar/payment-preview";
import { createTestnetHorizonVerificationClient, verifyTestnetPayment } from "../src/lib/stellar/payment-verification";
import { persistSignedTestnetPaymentAttempt, readTestnetPaymentAttempt, paymentAttemptStorageKey } from "../src/lib/stellar/payment-attempt";
import { ACCOUNT_RPC_URL, accountLedgerKey, trustlineLedgerKey } from "../src/lib/stellar/rpc-accounts";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";

const BASE = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";
const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const HASH = "ab".repeat(32);
const MAX_ID = "18446744073709551615";

function muxed(id: string): string {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(id));
  return StrKey.encodeMed25519PublicKey(Buffer.concat([StrKey.decodeEd25519PublicKey(BASE), bytes]));
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function verificationClient(destination: string, operationOverrides: Record<string, unknown> = {}) {
  const transaction = { hash: HASH, ledger: 123, successful: true, created_at: "2026-12-18T10:00:00Z", source_account: SOURCE, operation_count: 1 };
  const operation = {
    id: "789", transaction_hash: HASH, transaction_successful: true, source_account: SOURCE,
    type: "payment", from: SOURCE, to: BASE, amount: "1.0000000", asset_type: "native",
    to_muxed: destination, to_muxed_id: parseStellarDestination(destination)?.muxedId,
    ...operationOverrides,
  };
  const client = createTestnetHorizonVerificationClient({ fetchImpl: async (url) => {
    if (String(url).endsWith(`/transactions/${HASH}`)) return json(transaction);
    if (String(url).includes(`/transactions/${HASH}/operations`)) return json({ _embedded: { records: [operation] } });
    throw new Error(`Unexpected Horizon URL: ${url}`);
  } });
  return client;
}

test("muxed IDs 0 and uint64 max parse exactly; payment requests and saved contacts preserve each full M-address", () => {
  for (const id of ["0", MAX_ID]) {
    const address = muxed(id);
    const parsed = parseStellarDestination(address);
    assert.deepEqual(parsed, { address, baseAddress: BASE, muxedId: id });
    const request = createTestnetPaymentRequest(address, "0.0000001");
    assert.ok(request.ok);
    const fragment = paymentRequestFragment(request.request);
    const parsedRequest = parsePaymentRequestFragment(fragment);
    assert.ok(parsedRequest.ok);
    if (parsedRequest.ok) assert.equal(parsedRequest.request.destination, address);
  }
  const first = muxed("0");
  const last = muxed(MAX_ID);
  assert.notEqual(first, last);
  assert.ok(validContacts([{ label: "Zero", address: first }, { label: "Max", address: last }]));
  assert.equal(validContacts([{ label: "Duplicate", address: first }, { label: "Duplicate", address: first }]), false);
});

test("preview loads the base G account but encodes and decodes the full muxed recipient", async () => {
  const destination = muxed(MAX_ID);
  const keypair = Keypair.random();
  const source = keypair.publicKey();
  const intentResult = createPaymentIntent({
    intentId: "pi_muxedtest01", idempotencyKey: "muxed-idempotency-key-01",
    destination, amount: "1", asset: { type: "native", code: "XLM" }, network: "testnet",
  });
  assert.ok(intentResult.ok);
  const requested: string[] = [];
  const now = new Date();
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return json({
      account_id: source, sequence: "10", thresholds: { med_threshold: 1 },
      signers: [{ key: source, type: "ed25519_public_key", weight: 1 }],
      subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
      balances: [{ asset_type: "native", balance: "100.0000000", selling_liabilities: "0" }],
    });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${BASE}`) return json({ account_id: BASE, balances: [] });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/fee_stats`) return json({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`) return json({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5_000_000 }] } });
    throw new Error(`Unexpected Horizon URL: ${url}`);
  };
  const result = await buildUnsignedTestnetPaymentPreview(source, intentResult.intent, { fetchImpl, now: () => now });
  assert.ok(result.ok, JSON.stringify(!result.ok && result.error));
  assert.ok(requested.includes(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${BASE}`));
  assert.ok(!requested.includes(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`));
  const decoded = decodeUnsignedTestnetPaymentXdr(result.preview.unsignedXdr);
  assert.ok(decoded.ok);
  if (decoded.ok) assert.equal(decoded.value.destination, destination);
  const sdkTransaction = TransactionBuilder.fromXDR(result.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(sdkTransaction instanceof Transaction);
  if (sdkTransaction instanceof Transaction) {
    const operation = sdkTransaction.operations[0];
    assert.equal(operation.type, "payment");
    if (operation.type === "payment") assert.equal(operation.destination, destination);
  }

  const review = confirmUnsignedPaymentReview(result.preview, { acknowledged: true });
  assert.ok(review.ok);
  if (!review.ok) return;
  const signed = TransactionBuilder.fromXDR(result.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(signed instanceof Transaction);
  if (!(signed instanceof Transaction)) return;
  signed.sign(keypair);
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  const saved = await persistSignedTestnetPaymentAttempt(review.review, signed.toXDR(), {
    storage,
    now: () => now,
    withLock: async (_name, work) => work(),
  });
  assert.ok(saved.ok);
  if (saved.ok) {
    assert.equal(saved.attempt.version, 3);
    assert.equal(saved.attempt.destination, destination);
    assert.equal(readTestnetPaymentAttempt(storage, source).status, "stored");
    assert.ok(values.has(paymentAttemptStorageKey(source)));
  }
});

test("ledger verification requires the exact muxed ID and never credits the base G payment", async () => {
  for (const id of ["0", MAX_ID]) {
    const destination = muxed(id);
    const expected = { network: "testnet" as const, transactionHash: HASH, source: SOURCE, destination, amountStroops: BigInt(10_000_000), asset: { type: "native" as const, code: "XLM" as const } };
    const verified = await verifyTestnetPayment(expected, { client: verificationClient(destination), now: () => new Date("2026-12-18T10:01:00Z") });
    assert.equal(verified.status, "verified");
    if (verified.status === "verified") {
      assert.equal(verified.evidence.destination, destination);
      assert.equal(createVerifiedTestnetReceipt(verified.evidence)?.destination, destination);
    }

    const baseOnly = await verifyTestnetPayment(expected, {
      client: verificationClient(destination, { to_muxed: undefined, to_muxed_id: undefined }),
    });
    assert.equal(baseOnly.status, "mismatched");
    if (baseOnly.status === "mismatched") assert.ok(baseOnly.mismatches.includes("destination"));

    const wrongId = await verifyTestnetPayment(expected, {
      client: verificationClient(destination, { to_muxed_id: id === "0" ? "1" : "0" }),
    });
    assert.equal(wrongId.status, "malformed");
  }
});

test("issued muxed preview preserves the full destination while RPC reads exact base-account trustlines", async () => {
  const destination = muxed(MAX_ID);
  const issuer = Keypair.random().publicKey();
  const asset = new Asset("FEYO", issuer);
  const result = createPaymentIntent({
    intentId: "pi_muxedrpc01", idempotencyKey: "muxed-rpc-idempotency-01",
    destination, amount: "1", asset: { type: "issued", code: "FEYO", issuer }, network: "testnet",
  });
  assert.ok(result.ok);
  const requested = new Set<string>();
  const fetchImpl: typeof fetch = async (input, init) => {
    if (String(input) === `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`) return json({ _embedded: { records: [{ sequence: 100, base_reserve_in_stroops: 5_000_000 }] } });
    if (String(input).startsWith(STELLAR_TESTNET_HORIZON_URL)) return json({}, 503);
    assert.equal(String(input), ACCOUNT_RPC_URL);
    const request = JSON.parse(String(init?.body));
    if (request.method === "getFeeStats") {
      return json({ jsonrpc: "2.0", id: 1, result: { latestLedger: 100, inclusionFee: { p70: "100" } } });
    }
    assert.equal(request.method, "getLedgerEntries");
    const address = [SOURCE, BASE].find(value => request.params.keys.includes(accountLedgerKey(value).toXDR("base64")));
    assert.ok(address);
    const key = Keypair.fromPublicKey(address);
    const accountKey = accountLedgerKey(address).toXDR("base64");
    const trustKey = trustlineLedgerKey(address, asset).toXDR("base64");
    assert.ok(request.params.keys.includes(trustKey), "RPC must query the exact issued asset");
    requested.add(address);
    const account = xdr.LedgerEntryData.account(new xdr.AccountEntry({
      accountId: key.xdrPublicKey(), balance: BigInt(500000000), seqNum: BigInt(1000), numSubEntries: 1,
      inflationDest: null, flags: 0, homeDomain: "", thresholds: Uint8Array.of(1, 1, 1, 1),
      signers: [], ext: xdr.AccountEntryExt.v0(),
    }));
    const trustline = xdr.LedgerEntryData.trustline(new xdr.TrustLineEntry({
      accountId: key.xdrPublicKey(), asset: asset.toTrustLineXdrObject(), balance: BigInt(100000000),
      limit: BigInt(1000000000), flags: 1, ext: xdr.TrustLineEntryExt.v0(),
    }));
    return json({ jsonrpc: "2.0", id: 1, result: { latestLedger: 100, entries: [
      { key: accountKey, xdr: account.toXDR("base64"), lastModifiedLedgerSeq: 99 },
      { key: trustKey, xdr: trustline.toXDR("base64"), lastModifiedLedgerSeq: 99 },
    ] } });
  };
  const preview = await buildUnsignedTestnetPaymentPreview(SOURCE, result.intent, { fetchImpl });
  assert.ok(preview.ok, JSON.stringify(!preview.ok && preview.error));
  assert.deepEqual(requested, new Set([SOURCE, BASE]));
  assert.equal(preview.preview.rpcUsed, true);
  assert.equal(preview.preview.destination, destination);
  assert.deepEqual(preview.preview.asset, { type: "issued", code: "FEYO", issuer });
});
