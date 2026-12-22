import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { createPaymentIntent } from "../src/lib/payments/intent";
import type { PaymentMemo } from "../src/lib/payments/memo";
import {
  paymentAttemptStorageKey,
  persistSignedTestnetPaymentAttempt,
  readTestnetPaymentAttempt,
  reconcileTestnetPaymentAttempt,
  submitPersistedTestnetPaymentAttempt,
  type StoredTestnetPaymentAttempt,
} from "../src/lib/stellar/payment-attempt";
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
    removeItem: (key: string) => { values.delete(key); },
    values,
  };
}

async function signedFixture(store = storage(), memo?: PaymentMemo) {
  const intent = createPaymentIntent({
    intentId: "pi_attempt01", idempotencyKey: "attempt-key-00001", createdAt: now.toISOString(),
    destination, amount: "1.0000001", asset: { type: "native", code: "XLM" }, network: "testnet",
    ...(memo === undefined ? {} : { memo }),
  });
  assert.ok(intent.ok);
  const built = await buildUnsignedTestnetPaymentPreview(source, intent.intent, {
    now: () => now,
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/accounts/${source}`)) return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
      if (url.endsWith(`/accounts/${destination}`)) return new Response(JSON.stringify({ account_id: destination, balances: [] }), { status: 200 });
      if (url.endsWith("/fee_stats")) return new Response(JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }), { status: 200 });
      if (url.endsWith("/ledgers?order=desc&limit=1")) return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5_000_000 }] } }), { status: 200 });
      throw Error(`Unexpected URL ${url}`);
    }) as typeof fetch,
  });
  assert.ok(built.ok);
  const review = confirmUnsignedPaymentReview(built.preview, { acknowledged: true, now: () => now });
  assert.ok(review.ok);
  const tx = TransactionBuilder.fromXDR(built.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(tx instanceof Transaction);
  tx.sign(signer);
  const saved = await persistSignedTestnetPaymentAttempt(review.review, tx.toXDR(), { storage: store, now: () => now, withLock: async (_name, work) => work() });
  assert.ok(saved.ok, JSON.stringify(!saved.ok && saved));
  return { attempt: saved.attempt, store, review, signedXdr: tx.toXDR() };
}

function horizon(attempt: StoredTestnetPaymentAttempt, behavior: "missing" | "verified" | "failed", posts: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions` && init?.method === "POST") {
      posts.push(new URLSearchParams(String(init.body)).get("tx") ?? "");
      return new Response(JSON.stringify({ hash: attempt.transactionHash }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}`) {
      if (behavior === "missing") return new Response(null, { status: 404 });
      return new Response(JSON.stringify({ hash: attempt.transactionHash, ledger: 123, successful: behavior === "verified", created_at: now.toISOString(), source_account: source, operation_count: 1 }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) {
      return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`) {
      return new Response(JSON.stringify({ account_id: destination, data: {} }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`) {
      return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5_000_000 }] } }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}/operations?limit=200&order=asc`) {
      return new Response(JSON.stringify({ _embedded: { records: [{ id: "456", transaction_hash: attempt.transactionHash, transaction_successful: true, type: "payment", source_account: source, from: source, to: destination, amount: "1.0000001", asset_type: "native" }] } }), { status: 200 });
    }
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
}

test("signed attempt persists exact hash before broadcast and blocks changed or duplicate records", async () => {
  const { attempt, store, review, signedXdr } = await signedFixture();
  assert.equal(attempt.broadcastRequested, false);
  assert.equal(readTestnetPaymentAttempt(store, source).status, "stored");
  const again = await persistSignedTestnetPaymentAttempt(review.review, signedXdr, { storage: store, now: () => now, withLock: async (_name, work) => work() });
  assert.equal(!again.ok && again.code, "existing_attempt");
  const key = [...store.values.keys()][0];
  store.values.set(key, JSON.stringify({ ...attempt, destination: source }));
  assert.equal(readTestnetPaymentAttempt(store, source).status, "invalid");
  const mainnet = TransactionBuilder.fromXDR(review.review.preview.unsignedXdr, "Public Global Stellar Network ; September 2015");
  assert.ok(mainnet instanceof Transaction);
  mainnet.sign(signer);
  const wrongNetwork = await persistSignedTestnetPaymentAttempt(review.review, mainnet.toXDR(), {
    storage: storage(), now: () => now, withLock: async (_name, work) => work(),
  });
  assert.equal(!wrongNetwork.ok && wrongNetwork.code, "invalid");
});

test("saved native-XLM v1 attempts remain readable after v2 asset binding", async () => {
  const { attempt, store } = await signedFixture();
  const current = readTestnetPaymentAttempt(store, source);
  assert.equal(current.status, "stored");
  if (current.status === "stored") assert.equal(current.attempt.version, 2);
  const legacy: StoredTestnetPaymentAttempt = { ...attempt, version: 1, asset: undefined,
    intentFingerprint: [attempt.intentId, attempt.idempotencyKey, attempt.source, attempt.destination,
      attempt.amountStroops, attempt.feeStroops, attempt.sequence, attempt.minTime, attempt.maxTime,
      attempt.transactionHash].join("|") };
  delete legacy.asset;
  store.setItem([...store.values.keys()][0], JSON.stringify(legacy));
  const loaded = readTestnetPaymentAttempt(store, source);
  assert.equal(loaded.status, "stored");
  if (loaded.status === "stored") assert.equal(loaded.attempt.version, 1);
});

test("memo attempt v4 binds memo type and exact value to the saved envelope", async () => {
  const { attempt, store } = await signedFixture(storage(), { type: "text", value: "invoice🙂" });
  assert.equal(attempt.version, 4);
  assert.deepEqual(attempt.memo, { type: "text", value: "invoice🙂" });
  assert.equal(readTestnetPaymentAttempt(store, source).status, "stored");
  const key = paymentAttemptStorageKey(source);
  store.values.set(key, JSON.stringify({ ...attempt, memo: { type: "text", value: "changed" } }));
  assert.equal(readTestnetPaymentAttempt(store, source).status, "invalid");
});

test("missing latest reserve blocks native broadcast before POST", async () => {
  const { attempt, store } = await signedFixture();
  const posts: string[] = [];
  const base = horizon(attempt, "missing", posts);
  const fetchImpl: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/ledgers?order=desc&limit=1")) return new Response(JSON.stringify({ _embedded: { records: [] } }), { status: 200 });
    return base(input, init);
  };
  const result = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, fetchImpl,
    withLock: async (_name, work) => work(),
  });
  assert.equal(result.status, "blocked");
  assert.equal(posts.length, 0);
});

test("submission checks wallet and exact hash, then posts only the saved XDR", async () => {
  const { attempt, store, signedXdr } = await signedFixture();
  const posts: string[] = [];
  const denied = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => false, fetchImpl: horizon(attempt, "missing", posts),
    now: () => now, withLock: async (_name, work) => work(),
  });
  assert.equal(denied.status, "blocked");
  assert.equal(posts.length, 0);
  const unknown = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, fetchImpl: horizon(attempt, "missing", posts),
    now: () => now, withLock: async (_name, work) => work(),
  });
  assert.equal(unknown.status, "pending");
  assert.deepEqual(posts, [signedXdr]);
  const retry = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, fetchImpl: horizon(attempt, "missing", posts),
    now: () => now, withLock: async (_name, work) => work(),
  });
  assert.equal(retry.status, "pending");
  assert.deepEqual(posts, [signedXdr, signedXdr]);
  const persisted = readTestnetPaymentAttempt(store, source);
  assert.equal(persisted.status, "stored");
  assert.equal(persisted.attempt.broadcastRequested, true);
  const settled = await reconcileTestnetPaymentAttempt(attempt, { fetchImpl: horizon(attempt, "verified", posts) });
  assert.equal(settled.status, "verified");
  assert.equal(posts.length, 2);
});

test("Horizon outage prevents a POST; a success response alone never verifies a payment", async () => {
  const { attempt, store } = await signedFixture();
  const posts: string[] = [];
  const unavailable = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, now: () => now,
    withLock: async (_name, work) => work(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") posts.push("posted");
      throw Error(`Horizon unavailable: ${String(input)}`);
    }) as typeof fetch,
  });
  assert.equal(unavailable.status, "pending");
  assert.equal(posts.length, 0);
  const failed = await reconcileTestnetPaymentAttempt(attempt, { fetchImpl: horizon(attempt, "failed") });
  assert.equal(failed.status, "failed");
  const expired = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, now: () => new Date(now.getTime() + 301_000),
    withLock: async (_name, work) => work(), fetchImpl: horizon(attempt, "missing", posts),
  });
  assert.equal(expired.status, "pending");
  assert.equal(posts.length, 0);
});

test("wallet change after the hash lookup prevents broadcast", async () => {
  const { attempt, store } = await signedFixture();
  let checks = 0;
  const posts: string[] = [];
  const outcome = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store,
    confirmWallet: async () => ++checks === 1,
    fetchImpl: horizon(attempt, "missing", posts),
    now: () => now,
    withLock: async (_name, work) => work(),
  });
  assert.equal(outcome.status, "blocked");
  assert.equal(checks, 2);
  assert.equal(posts.length, 0);
});

test("a changed source sequence prevents broadcast after the hash is absent", async () => {
  const { attempt, store } = await signedFixture();
  const posts: string[] = [];
  const ordinary = horizon(attempt, "missing", posts);
  const outcome = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, now: () => now,
    withLock: async (_name, work) => work(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) {
        return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "11" }), { status: 200 });
      }
      return ordinary(input, init);
    }) as typeof fetch,
  });
  assert.equal(outcome.status, "blocked");
  assert.equal(posts.length, 0);
});

test("a destination that enables SEP-29 memo-required after signing prevents broadcast", async () => {
  const { attempt, store } = await signedFixture();
  const posts: string[] = [];
  const ordinary = horizon(attempt, "missing", posts);
  const outcome = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, now: () => now,
    withLock: async (_name, work) => work(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`) {
        return new Response(JSON.stringify({ account_id: destination, data: { "config.memo_required": "MQ==" } }), { status: 200 });
      }
      return ordinary(input, init);
    }) as typeof fetch,
  });
  assert.equal(outcome.status, "blocked");
  assert.equal(posts.length, 0);
});

test("an expired envelope can be cleared only after a newer closed ledger and a second 404", async () => {
  const { attempt, store } = await signedFixture();
  const afterExpiry = new Date(now.getTime() + 306_000);
  let hashLookups = 0;
  let posts = 0;
  const result = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, now: () => afterExpiry,
    withLock: async (_name, work) => work(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") { posts += 1; throw Error("No POST expected"); }
      if (url.endsWith(`/transactions/${attempt.transactionHash}`)) {
        hashLookups += 1;
        return new Response(null, { status: 404 });
      }
      if (url.endsWith("/ledgers?order=desc&limit=1")) {
        return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, closed_at: afterExpiry.toISOString() }] } }), { status: 200 });
      }
      throw Error(`Unexpected URL ${url}`);
    }) as typeof fetch,
  });
  assert.equal(result.status, "expired");
  assert.equal(hashLookups, 2);
  assert.equal(posts, 0);
});

test("a POST that ignores abort still ends at a bounded uncertain state", async () => {
  const { attempt, store } = await signedFixture();
  let posts = 0;
  const result = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, now: () => now,
    submissionTimeoutMs: 10, withLock: async (_name, work) => work(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts += 1;
        return new Promise<Response>(() => undefined);
      }
      if (String(input) === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) {
        return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
      }
      if (String(input) === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`) {
        return new Response(JSON.stringify({ account_id: destination, data: {} }), { status: 200 });
      }
      if (String(input) === `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`) {
        return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5_000_000 }] } }), { status: 200 });
      }
      assert.equal(String(input), `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}`);
      return new Response(null, { status: 404 });
    }) as typeof fetch,
  });
  assert.equal(result.status, "pending");
  assert.equal(posts, 1);
  assert.equal(readTestnetPaymentAttempt(store, source).status, "stored");
});

test("a disabled signer prevents broadcast after the hash is absent", async () => {
  const { attempt, store } = await signedFixture();
  const posts: string[] = [];
  const ordinary = horizon(attempt, "missing", posts);
  const outcome = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, now: () => now,
    withLock: async (_name, work) => work(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) {
        return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 0 }], sequence: "10" }), { status: 200 });
      }
      return ordinary(input, init);
    }) as typeof fetch,
  });
  assert.equal(outcome.status, "blocked");
  assert.equal(posts.length, 0);
  assert.equal(readTestnetPaymentAttempt(store, source).status, "stored");
});

test("encrypted backup preserves a signed attempt and refuses to replace a different unresolved record", async () => {
  const { exportBackup, previewRestore, applyRestore } = await import("../src/lib/backup.js");
  const { store, attempt } = await signedFixture();
  const sourceStorage = {
    ...store,
    get length() { return store.values.size; },
    key: (index: number) => [...store.values.keys()][index] ?? null,
  };
  const raw = await exportBackup(sourceStorage, "fixture-password-not-secret");
  const target = storage();
  const locks = { request: async (_name: string, _options: unknown, callback: () => unknown) => callback() } as unknown as LockManager;
  const plan = await previewRestore(raw, "fixture-password-not-secret", target);
  assert.equal(plan.entries[0].action, "add");
  await applyRestore(plan, target, locks);
  assert.deepEqual(readTestnetPaymentAttempt(target, attempt.source), { status: "stored", attempt });
  const key = [...store.values.keys()][0];
  target.setItem(key, JSON.stringify({ ...attempt, broadcastRequested: true }));
  const conflict = await previewRestore(raw, "fixture-password-not-secret", target);
  assert.equal(conflict.entries[0].action, "blocked");
  assert.equal(await applyRestore(conflict, target, locks), 0);
  assert.equal(JSON.parse(target.getItem(key)!).broadcastRequested, true);
});


test("a saved batch blocks ordinary payment persistence and broadcast under the same account lock", async () => {
  const f = await signedFixture();
  const key = "feyo.testnet.payment-attempt.v4." + source;
  const target = storage(); target.setItem(key, "unresolved-batch");
  const options = { storage: target, now: () => now, withLock: async <T>(_name: string, work: () => Promise<T>) => work() };
  assert.equal((await persistSignedTestnetPaymentAttempt(f.review.review, f.signedXdr, options)).ok, false);
  f.store.setItem(key, "unresolved-batch");
  const posts: string[] = [];
  const outcome = await submitPersistedTestnetPaymentAttempt(f.attempt, { storage: f.store, now: () => now,
    withLock: options.withLock, confirmWallet: async () => true, fetchImpl: horizon(f.attempt, "missing", posts) });
  assert.equal(outcome.status, "blocked"); assert.equal(posts.length, 0);
});
