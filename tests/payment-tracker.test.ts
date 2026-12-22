import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { createPaymentIntent } from "../src/lib/payments/intent";
import {
  describeHorizonResultCodes,
  persistSignedTestnetPaymentAttempt,
  readTestnetPaymentAttempt,
  submitPersistedTestnetPaymentAttempt,
  type StoredTestnetPaymentAttempt,
} from "../src/lib/stellar/payment-attempt";
import { defaultTrackerDelay, trackTestnetPaymentAttempt } from "../src/lib/stellar/payment-tracker";
import { buildUnsignedTestnetPaymentPreview, confirmUnsignedPaymentReview } from "../src/lib/stellar/payment-preview";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";

const signer = Keypair.random();
const source = signer.publicKey();
const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const now = new Date("2026-12-04T12:00:00Z");

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    values,
  };
}

async function savedAttempt(store = storage()) {
  const intent = createPaymentIntent({
    intentId: "pi_tracker0001", idempotencyKey: "tracker-key-0001", createdAt: now.toISOString(),
    destination, amount: "1.0000001", asset: { type: "native", code: "XLM" }, network: "testnet",
  });
  assert.ok(intent.ok);
  const built = await buildUnsignedTestnetPaymentPreview(source, intent.intent, {
    now: () => now,
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/accounts/${source}`)) return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
      if (url.endsWith(`/accounts/${destination}`)) return new Response(JSON.stringify({ account_id: destination, balances: [] }), { status: 200 });
      if (url.includes("/ledgers?")) return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5000000 }] } }), { status: 200 });
      if (url.endsWith("/fee_stats")) return new Response(JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }), { status: 200 });
      throw Error(`Unexpected URL ${url}`);
    }) as typeof fetch,
  });
  assert.ok(built.ok);
  const review = confirmUnsignedPaymentReview(built.preview, { acknowledged: true, now: () => now });
  assert.ok(review.ok);
  const tx = TransactionBuilder.fromXDR(built.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(tx instanceof Transaction);
  tx.sign(signer);
  const saved = await persistSignedTestnetPaymentAttempt(review.review, tx.toXDR(), {
    storage: store, now: () => now, withLock: async (_name, work) => work(),
  });
  assert.ok(saved.ok);
  return { attempt: saved.attempt, store };
}

function readFetch(attempt: StoredTestnetPaymentAttempt, verifyAfterChecks: number) {
  let checks = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}`) {
      checks += 1;
      if (checks < verifyAfterChecks) return new Response(null, { status: 404 });
      return new Response(JSON.stringify({ hash: attempt.transactionHash, ledger: 123, successful: true, created_at: now.toISOString(), source_account: source, operation_count: 1 }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}/operations?limit=200&order=asc`) {
      return new Response(JSON.stringify({ _embedded: { records: [{ id: "456", transaction_hash: attempt.transactionHash, transaction_successful: true, type: "payment", source_account: source, from: source, to: destination, amount: "1.0000001", asset_type: "native" }] } }), { status: 200 });
    }
    throw Error(`Unexpected read URL ${url}`);
  }) as typeof fetch;
  return { fetchImpl, getChecks: () => checks };
}

test("result codes are parsed strictly and only a valid 400 body yields a reason", () => {
  assert.match(describeHorizonResultCodes({ extras: { result_codes: { transaction: "tx_bad_seq" } } }) ?? "", /earlier send/);
  assert.equal(describeHorizonResultCodes({ extras: { result_codes: { transaction: "op_unknown_code" } } }), "Horizon reported the result code op_unknown_code; no ledger result was established.");
  assert.equal(describeHorizonResultCodes({ extras: "bad" }), undefined);
  assert.equal(describeHorizonResultCodes({ extras: { result_codes: { transaction: 42 } } }), undefined);
  assert.equal(describeHorizonResultCodes({ extras: { result_codes: { transaction: "bad-code" } } }), undefined);
  assert.match(describeHorizonResultCodes({ extras: { result_codes: { transaction: "tx_bad_seq", operations: ["op_no_trust"] } } }) ?? "", /op_no_trust/);
});

test("increasing tracker delay is bounded", () => {
  assert.equal(defaultTrackerDelay(0), 1_000);
  assert.equal(defaultTrackerDelay(1), 2_000);
  assert.equal(defaultTrackerDelay(2), 4_000);
  assert.equal(defaultTrackerDelay(20), 30_000);
});

test("tracker becomes verified without a click after several read-only checks", async () => {
  const { attempt } = await savedAttempt();
  const { fetchImpl, getChecks } = readFetch(attempt, 3);
  const sleeps: number[] = [];
  const progress: number[] = [];
  const result = await trackTestnetPaymentAttempt(attempt, {
    fetchImpl, now: () => now, maxChecks: 5, delayMs: (index) => index + 1,
    sleep: async (ms) => { sleeps.push(ms); },
    onProgress: (item) => { progress.push(item.checks); },
  });
  assert.equal(result.status, "final");
  assert.equal(result.checks, 3);
  assert.equal(getChecks(), 3);
  if (result.status === "final") assert.equal(result.outcome.status, "verified");
  assert.deepEqual(progress, [1, 2, 3]);
  assert.deepEqual(sleeps, [1, 2]);
});

test("tracker stops at the check limit without a final conclusion", async () => {
  const { attempt } = await savedAttempt();
  const { fetchImpl, getChecks } = readFetch(attempt, Number.MAX_SAFE_INTEGER);
  const result = await trackTestnetPaymentAttempt(attempt, {
    fetchImpl, now: () => now, maxChecks: 3, delayMs: () => 5, sleep: async () => {},
  });
  assert.equal(result.status, "limit");
  assert.equal(result.checks, 3);
  assert.equal(getChecks(), 3);
  if (result.status === "limit") assert.equal(result.outcome.status, "pending");
});

test("tracker stops on cancellation and ignores a late resolution", async () => {
  const { attempt } = await savedAttempt();
  const { fetchImpl } = readFetch(attempt, Number.MAX_SAFE_INTEGER);
  const controller = new AbortController();
  let progressAfterAbort = 0;
  const result = await trackTestnetPaymentAttempt(attempt, {
    fetchImpl, now: () => now, signal: controller.signal, maxChecks: 4,
    delayMs: () => 50,
    sleep: async () => { controller.abort(); },
    onProgress: () => { if (controller.signal.aborted) progressAfterAbort += 1; },
  });
  assert.equal(result.status, "cancelled");
  assert.equal(result.checks, 1);
  assert.equal(progressAfterAbort, 0);
});

test("a rejected POST with a result code stays pending and does not send a second POST", async () => {
  const { attempt, store } = await savedAttempt();
  const posts: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions` && init?.method === "POST") {
      posts.push(new URLSearchParams(String(init.body)).get("tx") ?? "");
      return new Response(JSON.stringify({ type: "https://stellar.org/horizon-errors/transaction_failed", status: 400, extras: { result_codes: { transaction: "tx_bad_seq" } } }), { status: 400 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}`) return new Response(null, { status: 404 });
    if (url.includes("/ledgers?")) return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5000000 }] } }), { status: 200 });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`) return new Response(JSON.stringify({ account_id: destination, data: {} }), { status: 200 });
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
  const outcome = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, fetchImpl, now: () => now,
    withLock: async (_name, work) => work(),
  });
  assert.equal(outcome.status, "pending");
  assert.equal(posts.length, 1);
  if (outcome.status === "pending") {
    assert.match(outcome.rejectionReason ?? "", /tx_bad_seq/);
    assert.equal(outcome.httpStatus, 400);
  }
  assert.equal(readTestnetPaymentAttempt(store, source).status, "stored");
});

test("a rejected POST followed by ledger evidence verifies without resubmitting", async () => {
  const { attempt, store } = await savedAttempt();
  const posts: string[] = [];
  let hashLookups = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions` && init?.method === "POST") {
      posts.push(new URLSearchParams(String(init.body)).get("tx") ?? "");
      return new Response(JSON.stringify({ status: 400, extras: { result_codes: { transaction: "tx_bad_seq" } } }), { status: 400 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}`) {
      // First lookup (before POST) is absent; the later exact-hash read lands.
      hashLookups += 1;
      if (hashLookups === 1) return new Response(null, { status: 404 });
      return new Response(JSON.stringify({ hash: attempt.transactionHash, ledger: 123, successful: true, created_at: now.toISOString(), source_account: source, operation_count: 1 }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}/operations?limit=200&order=asc`) return new Response(JSON.stringify({ _embedded: { records: [{ id: "456", transaction_hash: attempt.transactionHash, transaction_successful: true, type: "payment", source_account: source, from: source, to: destination, amount: "1.0000001", asset_type: "native" }] } }), { status: 200 });
    if (url.includes("/ledgers?")) return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5000000 }] } }), { status: 200 });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`) return new Response(JSON.stringify({ account_id: destination, data: {} }), { status: 200 });
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
  const outcome = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, fetchImpl, now: () => now,
    withLock: async (_name, work) => work(),
  });
  assert.equal(outcome.status, "verified");
  assert.equal(posts.length, 1);
});
