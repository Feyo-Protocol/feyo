import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import {
  buildUnsignedRefundablePaymentPreview,
  canTakeBackRefundablePayment,
  confirmRefundablePaymentReview,
  decodeUnsignedRefundablePaymentXdr,
  fetchSentRefundablePayments,
  persistSignedRefundableAttempt,
  saveSentRefundableRecord,
  signReviewedRefundablePayment,
  submitPersistedRefundableAttempt,
} from "../src/lib/stellar/refundable-payment";
import type { WalletProvider, WalletState } from "../src/wallet/types";

const senderKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 31));
const recipientKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 32));
const issuerKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 33));
const SOURCE = senderKey.publicKey();
const RECIPIENT = recipientKey.publicKey();
const ISSUER = issuerKey.publicKey();
const NOW_DATE = new Date("2026-12-20T10:00:00Z");
const NOW_SEC = BigInt(Math.floor(NOW_DATE.getTime() / 1000));
const DEADLINE_SEC = NOW_SEC + BigInt(3600);
const BALANCE_ID = "00000000" + "cd".repeat(32);

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

const fakeLock = async <R,>(_name: string, fn: () => Promise<R>) => fn();

function makeWalletState(): WalletState {
  return {
    status: "connected",
    account: {
      address: SOURCE,
      network: {
        network: "TESTNET",
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      },
    },
    error: null,
  };
}

function makeProvider(): WalletProvider {
  return {
    isConnected: async () => ({ isConnected: true }),
    requestAccess: async () => ({ address: SOURCE }),
    getAddress: async () => ({ address: SOURCE }),
    getNetwork: async () => ({
      network: "TESTNET",
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    }),
    signTransaction: async (xdr) => {
      const tx = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE) as Transaction;
      tx.sign(senderKey);
      return { signedTxXdr: tx.toXDR(), signerAddress: SOURCE };
    },
  };
}

function makeHorizon(options: { balanceXlm?: string; posts?: string[]; confirmed?: boolean } = {}): typeof fetch {
  let txHash = "";
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    if (init?.method === "POST" && u.pathname === "/transactions") {
      const txXdr = new URLSearchParams(String(init.body)).get("tx") ?? "";
      const tx = TransactionBuilder.fromXDR(txXdr, STELLAR_TESTNET_PASSPHRASE) as Transaction;
      txHash = Buffer.from(tx.hash()).toString("hex");
      options.posts?.push(txHash);
      return new Response(JSON.stringify({ hash: txHash }), { status: 200 });
    }
    if (u.pathname === `/accounts/${SOURCE}`) {
      return new Response(
        JSON.stringify({
          account_id: SOURCE,
          sequence: "100",
          subentry_count: 1,
          num_sponsoring: 0,
          num_sponsored: 0,
          thresholds: { med_threshold: 1 },
          signers: [{ type: "ed25519_public_key", key: SOURCE, weight: 1 }],
          balances: [
            {
              asset_type: "native",
              balance: options.balanceXlm ?? "50.0000000",
              selling_liabilities: "0.0000000",
            },
            {
              asset_type: "credit_alphanum4",
              asset_code: "USDC",
              asset_issuer: ISSUER,
              balance: "100.0000000",
              selling_liabilities: "0.0000000",
              is_authorized: true,
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (u.pathname === "/fee_stats") {
      return new Response(
        JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }),
        { status: 200 },
      );
    }
    if (u.pathname === "/ledgers") {
      return new Response(
        JSON.stringify({
          _embedded: { records: [{ sequence: 50000, base_reserve_in_stroops: 5_000_000, closed_at: NOW_DATE.toISOString() }] },
        }),
        { status: 200 },
      );
    }
    if (u.pathname.startsWith("/transactions/") && u.pathname.endsWith("/effects")) {
      return new Response(
        JSON.stringify({
          _embedded: {
            records: [{ type: "claimable_balance_created", balance_id: BALANCE_ID }],
          },
        }),
        { status: 200 },
      );
    }
    if (u.pathname.startsWith("/transactions/")) {
      if (options.confirmed && txHash && u.pathname.endsWith(txHash)) {
        return new Response(
          JSON.stringify({ hash: txHash, ledger: 50001, successful: true }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

test("built XDR gives recipient a 'before' condition and sender a 'not before' condition, verified by decoding", async () => {
  const built = await buildUnsignedRefundablePaymentPreview(
    SOURCE,
    {
      recipient: RECIPIENT,
      asset: { type: "native", code: "XLM" },
      amount: "10",
      deadlineEpoch: DEADLINE_SEC.toString(),
    },
    { fetchImpl: makeHorizon(), now: () => NOW_DATE },
  );
  assert.ok(built.ok, built.ok ? "" : built.message);
  const preview = built.value;
  // 2 claimants lock 2 base reserves (2 * 0.5 XLM = 1 XLM)
  assert.equal(preview.lockedReserveStroops, "10000000");
  assert.equal(preview.lockedReserveXlm, "1");

  // Decode raw XDR independently with Stellar SDK
  const tx = TransactionBuilder.fromXDR(preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE) as Transaction;
  assert.equal(tx.operations.length, 1);
  assert.equal(tx.signatures.length, 0);
  const op = tx.operations[0];
  assert.equal(op.type, "createClaimableBalance");
  assert.equal(op.claimants.length, 2);

  const rec = op.claimants.find((c) => c.destination === RECIPIENT);
  const snd = op.claimants.find((c) => c.destination === SOURCE);
  assert.ok(rec);
  assert.ok(snd);
  assert.equal(rec.predicate.type, "claimPredicateBeforeAbsoluteTime");
  if (rec.predicate.type === "claimPredicateBeforeAbsoluteTime") {
    assert.equal(String(rec.predicate.absBefore), DEADLINE_SEC.toString());
  }
  assert.equal(snd.predicate.type, "claimPredicateNot");
  if (snd.predicate.type === "claimPredicateNot") {
    assert.equal(snd.predicate.notPredicate?.type, "claimPredicateBeforeAbsoluteTime");
    if (snd.predicate.notPredicate?.type === "claimPredicateBeforeAbsoluteTime") {
      assert.equal(String(snd.predicate.notPredicate.absBefore), DEADLINE_SEC.toString());
    }
  }

  // Decoder and transaction inspector also confirm both claimants & plain conditions
  const decoded = decodeUnsignedRefundablePaymentXdr(preview.unsignedXdr);
  assert.ok(decoded.ok);
  assert.equal(decoded.value.recipient, RECIPIENT);
  assert.equal(decoded.value.deadlineEpoch, DEADLINE_SEC.toString());
  const claimantsField = preview.inspection.operations[0].fields.find((f) => f.name === "claimants");
  assert.ok(claimantsField);
  assert.match(claimantsField.value, /can claim before/);
  assert.match(claimantsField.value, /not before/);

  // Issued assets are also supported
  const issued = await buildUnsignedRefundablePaymentPreview(
    SOURCE,
    {
      recipient: RECIPIENT,
      asset: { type: "issued", code: "USDC", issuer: ISSUER },
      amount: "25",
      deadlineEpoch: DEADLINE_SEC.toString(),
    },
    { fetchImpl: makeHorizon(), now: () => NOW_DATE },
  );
  assert.ok(issued.ok, issued.ok ? "" : issued.message);
  assert.deepEqual(issued.value.asset, { type: "issued", code: "USDC", issuer: ISSUER });

  // Insufficient spendable XLM including the 1 XLM locked reserve is refused before signing
  const lowXlm = await buildUnsignedRefundablePaymentPreview(
    SOURCE,
    {
      recipient: RECIPIENT,
      asset: { type: "native", code: "XLM" },
      amount: "10",
      deadlineEpoch: DEADLINE_SEC.toString(),
    },
    { fetchImpl: makeHorizon({ balanceXlm: "12.0000000" }), now: () => NOW_DATE },
  );
  assert.equal(lowXlm.ok, false);
  if (!lowXlm.ok) assert.match(lowXlm.message, /locked reserve/i);
});

test("reclaiming before the deadline is refused with a clear reason, and allowed at or after deadline", () => {
  const waitingPayment = {
    deadlineEpoch: DEADLINE_SEC.toString(),
    status: "waiting" as const,
    claimableBalance: {
      id: BALANCE_ID,
      sponsor: SOURCE,
      asset: { type: "native" as const, code: "XLM" },
      amount: "10.0000000",
      createdAt: NOW_DATE.toISOString(),
      condition: { not: { abs_before_epoch: DEADLINE_SEC.toString() } },
    },
  };

  // 1 second before deadline -> refused with clear reason (and never calls it "cancelled")
  const early = canTakeBackRefundablePayment(waitingPayment, DEADLINE_SEC - BigInt(1));
  assert.equal(early.allowed, false);
  if (!early.allowed) {
    assert.match(early.reason, /Cannot take back before/i);
    assert.match(early.reason, /ledger closes/i);
    assert.doesNotMatch(early.reason, /cancel/i);
  }

  // Exact deadline second -> allowed
  const ready = canTakeBackRefundablePayment(
    { ...waitingPayment, status: "ready_to_take_back" },
    DEADLINE_SEC,
  );
  assert.equal(ready.allowed, true);

  // Already claimed -> refused clearly
  const claimed = canTakeBackRefundablePayment(
    { deadlineEpoch: DEADLINE_SEC.toString(), status: "claimed" },
    DEADLINE_SEC + BigInt(10),
  );
  assert.equal(claimed.allowed, false);
  if (!claimed.allowed) assert.match(claimed.reason, /already been claimed/i);
});

test("saved attempt protects against sending twice", async () => {
  const storage = makeStorage();
  const posts: string[] = [];
  const fetchImpl = makeHorizon({ posts, confirmed: false });
  const built = await buildUnsignedRefundablePaymentPreview(
    SOURCE,
    {
      recipient: RECIPIENT,
      asset: { type: "native", code: "XLM" },
      amount: "5",
      deadlineEpoch: DEADLINE_SEC.toString(),
    },
    { fetchImpl, now: () => NOW_DATE },
  );
  assert.ok(built.ok);
  const reviewed = confirmRefundablePaymentReview(built.value, {
    acknowledged: true,
    now: () => NOW_DATE,
  });
  assert.ok(reviewed.ok);
  const signed = await signReviewedRefundablePayment(
    reviewed.value,
    makeProvider(),
    makeWalletState,
    { approved: true, fetchImpl, now: () => NOW_DATE },
  );
  assert.ok(signed.ok);

  const saved = await persistSignedRefundableAttempt(reviewed.value, signed.value, {
    storage,
    now: () => NOW_DATE,
    withLock: fakeLock,
  });
  assert.ok(saved.ok);

  // Trying to save a second attempt while one exists is blocked
  const duplicateSave = await persistSignedRefundableAttempt(reviewed.value, signed.value, {
    storage,
    now: () => NOW_DATE,
    withLock: fakeLock,
  });
  assert.equal(duplicateSave.ok, false);
  if (!duplicateSave.ok) assert.match(duplicateSave.message, /avoid sending twice/i);

  storage.setItem("feyo.testnet.network-epoch.v1", JSON.stringify({ version: 1, networkPassphrase: "Test SDF Network ; September 2015", highestLedger: 1, observedAt: "2100-01-01T00:00:00Z", resetDetectedAt: "2100-01-01T00:00:00Z" }));
  const preReset = await submitPersistedRefundableAttempt(saved.value, { storage, fetchImpl, confirmWallet: async () => true, now: () => NOW_DATE, withLock: fakeLock });
  assert.equal(preReset.status, "blocked");
  assert.match(preReset.status === "blocked" ? preReset.message : "", /before the reset/);
  assert.equal(posts.length, 0);
  storage.removeItem("feyo.testnet.network-epoch.v1");

  // First submission posts once; second submission while pending does NOT post again
  const firstSubmit = await submitPersistedRefundableAttempt(saved.value, {
    storage,
    fetchImpl,
    confirmWallet: async () => true,
    now: () => NOW_DATE,
    withLock: fakeLock,
  });
  assert.equal(firstSubmit.status, "pending");
  assert.equal(posts.length, 1);

  const secondSubmit = await submitPersistedRefundableAttempt(saved.value, {
    storage,
    fetchImpl,
    confirmWallet: async () => true,
    now: () => NOW_DATE,
    withLock: fakeLock,
  });
  assert.equal(secondSubmit.status, "pending");
  assert.equal(posts.length, 1, "must never POST a second time once broadcast was requested");
});

test("fetchSentRefundablePayments classifies waiting, ready_to_take_back, and claimed balances", async () => {
  const storage = makeStorage();
  const waitingId = "00000000" + "11".repeat(32);
  const readyId = "00000000" + "22".repeat(32);
  const claimedId = "00000000" + "33".repeat(32);

  saveSentRefundableRecord(storage, {
    balanceId: claimedId,
    transactionHash: "f".repeat(64),
    sponsor: SOURCE,
    recipient: RECIPIENT,
    asset: { type: "native", code: "XLM" },
    amount: "7",
    deadlineEpoch: DEADLINE_SEC.toString(),
    createdAt: NOW_DATE.toISOString(),
  });

  const fetchImpl = (async (url: string | URL | Request) => {
    const u = new URL(String(url));
    if (u.pathname === "/claimable_balances") {
      return new Response(
        JSON.stringify({
          _embedded: {
            records: [
              {
                id: waitingId,
                sponsor: SOURCE,
                asset: "native",
                amount: "10.0000000",
                created_at: NOW_DATE.toISOString(),
                claimants: [
                  { destination: RECIPIENT, predicate: { abs_before_epoch: (NOW_SEC + BigInt(600)).toString() } },
                  { destination: SOURCE, predicate: { not: { abs_before_epoch: (NOW_SEC + BigInt(600)).toString() } } },
                ],
              },
              {
                id: readyId,
                sponsor: SOURCE,
                asset: "native",
                amount: "4.0000000",
                created_at: NOW_DATE.toISOString(),
                claimants: [
                  { destination: RECIPIENT, predicate: { abs_before_epoch: (NOW_SEC - BigInt(10)).toString() } },
                  { destination: SOURCE, predicate: { not: { abs_before_epoch: (NOW_SEC - BigInt(10)).toString() } } },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const list = await fetchSentRefundablePayments(SOURCE, {
    storage,
    fetchImpl,
    now: () => NOW_DATE,
  });
  assert.ok(list.ok);
  const byId = new Map(list.value.map((item) => [item.balanceId, item]));
  assert.equal(byId.get(waitingId)?.status, "waiting");
  assert.equal(byId.get(readyId)?.status, "ready_to_take_back");
  assert.equal(byId.get(claimedId)?.status, "claimed");
});
