import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { archiveAndClearResolvedPaymentAttempt, deleteAllPaymentHistory, deletePaymentHistoryEntry, isPaymentHistoryEntry, MAX_PAYMENT_HISTORY_ENTRIES, paymentHistoryStorageKey, readTestnetPaymentHistory, updatePaymentHistoryCheck } from "../src/lib/payments/history";
import { persistSignedTestnetPaymentAttempt, readTestnetPaymentAttempt, reconcileTestnetPaymentAttempt, type StoredTestnetPaymentAttempt } from "../src/lib/stellar/payment-attempt";
import { buildUnsignedTestnetPaymentPreview, confirmUnsignedPaymentReview } from "../src/lib/stellar/payment-preview";
import { createPaymentIntent } from "../src/lib/payments/intent";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";

const signer = Keypair.random();
const source = signer.publicKey();
const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const now = new Date("2026-12-05T10:00:00.000Z");

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

async function savedAttempt(storage: ReturnType<typeof memoryStorage>) {
  const result = createPaymentIntent({
    intentId: "pi_historytest01", idempotencyKey: "history-test-key-001", createdAt: now.toISOString(),
    destination, amount: "1.25", asset: { type: "native", code: "XLM" }, network: "testnet",
  });
  assert.ok(result.ok);
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return new Response(JSON.stringify({
      account_id: source, sequence: "10", thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }],
      subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
      balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }],
    }));
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`) return new Response(JSON.stringify({ account_id: destination, data: {}, balances: [] }));
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/fee_stats`) return new Response(JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }));
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`) return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5_000_000 }] } }));
    throw new Error(`Unexpected URL ${url}`);
  };
  const built = await buildUnsignedTestnetPaymentPreview(source, result.intent, { fetchImpl, now: () => now });
  assert.ok(built.ok);
  const reviewed = confirmUnsignedPaymentReview(built.preview, { acknowledged: true, now: () => now });
  assert.ok(reviewed.ok);
  const tx = TransactionBuilder.fromXDR(built.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok("sign" in tx);
  tx.sign(signer);
  const saved = await persistSignedTestnetPaymentAttempt(reviewed.review, tx.toXDR(), {
    storage, now: () => now, withLock: async (_name, work) => work(),
  });
  assert.ok(saved.ok);
  return saved.attempt;
}

async function expiredOutcome(attempt: StoredTestnetPaymentAttempt) {
  const later = new Date((Number(attempt.maxTime) + 60) * 1000);
  const outcome = await reconcileTestnetPaymentAttempt(attempt, {
    now: () => later,
    fetchImpl: (async (input: RequestInfo | URL) => String(input).includes("/ledgers?")
      ? new Response(JSON.stringify({ _embedded: { records: [{ sequence: 124, closed_at: later.toISOString() }] } }))
      : new Response(null, { status: 404 })) as typeof fetch,
  });
  assert.equal(outcome.status, "expired");
  return outcome;
}

function entry(hash: string, changes: Record<string, unknown> = {}) {
  return {
    transactionHash: hash,
    source,
    destination,
    amountStroops: "12500000",
    asset: { type: "native", code: "XLM" },
    outcome: "verified",
    ledger: 123,
    finishedAt: now.toISOString(),
    lastCheckedAt: now.toISOString(),
    lastCheck: "verified",
    lastCheckedLedger: 123,
    ...changes,
  };
}

test("history validation skips malformed and duplicate entries while keeping valid facts", () => {
  const store = memoryStorage();
  const valid = entry("ab".repeat(32));
  store.setItem(paymentHistoryStorageKey(source), JSON.stringify({ version: 1, entries: [valid, { ...valid, signedXdr: "secret" }, valid] }));
  const read = readTestnetPaymentHistory(store, source);
  assert.equal(read.status, "ok");
  if (read.status === "ok") {
    assert.equal(read.entries.length, 1);
    assert.equal(read.skippedEntries, 2);
    assert.equal(isPaymentHistoryEntry(read.entries[0], source), true);
  }
});

test("history limit is fixed at 50 and corrupt envelopes do not leak into a different account", () => {
  const store = memoryStorage();
  const entries = Array.from({ length: MAX_PAYMENT_HISTORY_ENTRIES + 5 }, (_, index) => entry(index.toString(16).padStart(64, "0")));
  store.setItem(paymentHistoryStorageKey(source), JSON.stringify({ version: 1, entries }));
  const read = readTestnetPaymentHistory(store, source);
  assert.equal(read.status, "ok");
  if (read.status === "ok") assert.equal(read.entries.length, MAX_PAYMENT_HISTORY_ENTRIES);
  assert.deepEqual(readTestnetPaymentHistory(store, destination), { status: "ok", entries: [], skippedEntries: 0 });
  store.setItem(paymentHistoryStorageKey(source), "{");
  assert.equal(readTestnetPaymentHistory(store, source).status, "corrupt");
});

test("archive saves public facts before clearing XDR; repeated clears add no duplicate", async () => {
  const store = memoryStorage();
  const attempt = await savedAttempt(store);
  const result = await archiveAndClearResolvedPaymentAttempt(store, source, attempt.attemptId, await expiredOutcome(attempt), { now: () => now, withLock: async (_name, work) => work() });
  assert.equal(result.ok, true);
  assert.equal(readTestnetPaymentAttempt(store, source).status, "empty");
  const raw = store.getItem(paymentHistoryStorageKey(source)) ?? "";
  assert.equal(raw.includes("signedXdr"), false);
  assert.equal(raw.includes(attempt.signedXdr), false);
  const history = readTestnetPaymentHistory(store, source);
  assert.equal(history.status, "ok");
  if (history.status === "ok") assert.equal(history.entries.length, 1);
  const repeated = await archiveAndClearResolvedPaymentAttempt(store, source, attempt.attemptId, await expiredOutcome(attempt), { withLock: async (_name, work) => work() });
  assert.equal(repeated.ok, false);
  const after = readTestnetPaymentHistory(store, source);
  assert.equal(after.status === "ok" && after.entries.length, 1);
});

test("history write failure keeps the signed attempt and reports the storage failure", async () => {
  const store = memoryStorage();
  const attempt = await savedAttempt(store);
  const set = store.setItem;
  store.setItem = () => { throw new Error("quota"); };
  const result = await archiveAndClearResolvedPaymentAttempt(store, source, attempt.attemptId, await expiredOutcome(attempt), { withLock: async (_name, work) => work() });
  store.setItem = set;
  assert.equal(result.ok, false);
  assert.equal(readTestnetPaymentAttempt(store, source).status, "stored");
});

test("history checks, deletes one entry and clears all under the account lock", async () => {
  const store = memoryStorage();
  const first = entry("ab".repeat(32));
  const second = entry("cd".repeat(32));
  store.setItem(paymentHistoryStorageKey(source), JSON.stringify({ version: 1, entries: [first, second] }));
  let lockName = "";
  const withLock = async <T,>(name: string, work: () => Promise<T>): Promise<T> => { lockName = name; return await work(); };
  const updated = await updatePaymentHistoryCheck(store, source, first.transactionHash, "unavailable", undefined, { withLock });
  assert.equal(updated.ok, true);
  assert.equal(lockName, `feyo:testnet:submit:${source}`);
  const removed = await deletePaymentHistoryEntry(store, source, first.transactionHash, { withLock });
  assert.equal(removed.ok, true);
  const cleared = await deleteAllPaymentHistory(store, source, { withLock });
  assert.equal(cleared.ok, true);
  assert.deepEqual(readTestnetPaymentHistory(store, source), { status: "ok", entries: [], skippedEntries: 0 });
});

test("copied completion flags cannot clear an unresolved signed attempt", async () => {
  const store = memoryStorage();
  const attempt = await savedAttempt(store);
  const actual = await expiredOutcome(attempt);
  const forged = { ...actual };
  const result = await archiveAndClearResolvedPaymentAttempt(store, source, attempt.attemptId, forged, {
    withLock: async (_name, work) => work(),
  });
  assert.equal(result.ok, false);
  assert.equal(readTestnetPaymentAttempt(store, source).status, "stored");
});
