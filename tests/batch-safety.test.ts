import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { buildUnsignedTestnetPaymentBatch, clearResolvedTestnetPaymentBatchAttempt, confirmUnsignedTestnetPaymentBatchReview, persistSignedTestnetPaymentBatchAttempt, readTestnetPaymentBatchAttempt, reconcilePersistedTestnetPaymentBatchAttempt, submitPersistedTestnetPaymentBatchAttempt, type BatchLock, type UnsignedTestnetBatchPreview } from "../src/lib/payments/batch";
import { claimAttemptStorageKey, paymentAttemptStorageKey, paymentBatchAttemptStorageKey } from "../src/lib/stellar/attempt-keys";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import { exportBackup, previewRestore, applyRestore } from "../src/lib/backup";
import { createTestnetHorizonVerificationClient, verifyTestnetPaymentBatch } from "../src/lib/stellar/payment-verification";
const key = Keypair.random(), source = key.publicKey();
const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const issuer = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const csv = `recipient,amount,asset\n${destination},1,XLM\n${destination},2,XLM\n${destination},3,XLM`;
const time = new Date("2026-12-19T12:00:00Z"), now = () => time;
const lock: BatchLock = async (name, work) => { assert.equal(name, "feyo:testnet:submit:" + source); return work(); };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function storage() {
  const entries = new Map<string, string>();
  return { get length() { return entries.size; }, key: (i: number) => [...entries.keys()][i] ?? null, getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => { entries.set(k, v); }, removeItem: (k: string) => { entries.delete(k); } };
}
function account(address: string) {
  return { account_id: address, sequence: "100", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, data: {}, thresholds: { med_threshold: 1 }, signers: [{ key: address, type: "ed25519_public_key", weight: 1 }], balances: [
    { asset_type: "native", balance: "100", selling_liabilities: "0" },
    { asset_type: "credit_alphanum4", asset_code: "USD", asset_issuer: issuer, balance: "100", selling_liabilities: "0", buying_liabilities: "0", limit: "200", is_authorized: true },
  ] };
}
function reads(change?: (value: ReturnType<typeof account>, address: string) => unknown, fee = "100"): typeof fetch {
  return async input => {
    const url = new URL(String(input));
    if (url.pathname === "/fee_stats") return json({ last_ledger_base_fee: fee, fee_charged: { p70: fee } });
    if (url.pathname === "/ledgers") return json({ _embedded: { records: [{ sequence: 123, base_reserve_in_stroops: 5000000, closed_at: "2026-12-19T12:06:00Z" }] } });
    if (url.pathname.startsWith("/transactions/")) return json({}, 404);
    const address = url.pathname.split("/").pop()!;
    const result = account(address);
    return json(change ? change(result, address) : result);
  };
}
async function fixture() {
  const built = await buildUnsignedTestnetPaymentBatch(source, csv, { fetchImpl: reads(), now });
  assert.ok(built.ok);
  const reviewed = confirmUnsignedTestnetPaymentBatchReview(built.preview, { acknowledged: true, now });
  assert.ok(reviewed.ok);
  const tx = TransactionBuilder.fromXDR(built.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(tx instanceof Transaction); tx.sign(key);
  const store = storage();
  const saved = await persistSignedTestnetPaymentBatchAttempt(reviewed.review, tx.toXDR(), { storage: store, now, withLock: lock });
  assert.ok(saved.ok);
  return { preview: built.preview, review: reviewed.review, signedXdr: tx.toXDR(), store, attempt: saved.attempt };
}

test("batch persistence requires original review, unchanged display metadata and the shared account lock", async () => {
  const f = await fixture();
  for (const review of [{ ...f.review }, { preview: f.preview, reviewedAt: time.toISOString() }]) {
    assert.equal((await persistSignedTestnetPaymentBatchAttempt(review, f.signedXdr, { storage: storage(), now, withLock: lock })).ok, false);
  }
  for (const change of [
    (p: UnsignedTestnetBatchPreview) => { p.rows[0].amount = "999"; },
    (p: UnsignedTestnetBatchPreview) => { p.rows[1].duplicateOf = undefined; },
    (p: UnsignedTestnetBatchPreview) => { p.totals[0].amount = "1"; },
    (p: UnsignedTestnetBatchPreview) => { p.sourceAccountSequence = "1"; },
    (p: UnsignedTestnetBatchPreview) => { p.rows[0].rowNumber = 0; },
  ]) {
    const preview = structuredClone(f.preview); change(preview);
    assert.equal(confirmUnsignedTestnetPaymentBatchReview(preview, { acknowledged: true, now }).ok, false);
    const raw = JSON.parse(f.store.getItem(paymentBatchAttemptStorageKey(source))!);
    raw.preview = JSON.parse(JSON.stringify(preview, (_k, v) => typeof v === "bigint" ? v.toString() : v));
    const target = storage(); target.setItem(paymentBatchAttemptStorageKey(source), JSON.stringify(raw));
    assert.equal(readTestnetPaymentBatchAttempt(target, source).status, "invalid");
  }
  const other = Keypair.random().publicKey(), raw = JSON.parse(f.store.getItem(paymentBatchAttemptStorageKey(source))!);
  raw.source = other;
  const target = storage(); target.setItem(paymentBatchAttemptStorageKey(other), JSON.stringify(raw));
  assert.equal(readTestnetPaymentBatchAttempt(target, other).status, "invalid");
});

test("classic, claim, invalid and already saved attempts block another batch without overwriting", async () => {
  const f = await fixture();
  for (const otherKey of [claimAttemptStorageKey(source), paymentAttemptStorageKey(source), paymentBatchAttemptStorageKey(source)]) {
    const target = storage(); target.setItem(otherKey, "invalid-but-unresolved");
    assert.equal((await persistSignedTestnetPaymentBatchAttempt(f.review, f.signedXdr, { storage: target, now, withLock: lock })).ok, false);
    assert.equal(target.getItem(otherKey), "invalid-but-unresolved");
  }
  assert.equal((await persistSignedTestnetPaymentBatchAttempt(f.review, f.signedXdr, { storage: storage(), now: () => new Date("2026-12-19T13:00:00Z"), withLock: lock })).ok, false);
});

test("fresh preflight refuses reserve, liabilities, memo, signer, sequence, fee and trustline changes before POST", async () => {
  const f = await fixture();
  const variants = [
    reads((a, address) => address === source ? { ...a, balances: [{ asset_type: "native", balance: "6.5", selling_liabilities: "0" }] } : a),
    reads((a, address) => address === source ? { ...a, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "99" }] } : a),
    reads((a, address) => address === destination ? { ...a, data: { "config.memo_required": "MQ==" } } : a),
    reads((a, address) => address === source ? { ...a, thresholds: { med_threshold: 2 } } : a),
    reads((a, address) => address === source ? { ...a, sequence: "101" } : a),
    reads(undefined, "200"),
  ];
  for (const fetchRead of variants) {
    let posts = 0;
    const fetchImpl: typeof fetch = async (input, init) => { if (init?.method === "POST") posts++; return fetchRead(input, init); };
    const outcome = await submitPersistedTestnetPaymentBatchAttempt({ storage: f.store, source, now, withLock: lock, confirmWallet: async () => true, fetchImpl });
    assert.equal(outcome.status, "blocked"); assert.equal(posts, 0);
    assert.equal(readTestnetPaymentBatchAttempt(f.store, source).status, "stored");
  }
  const issued = await buildUnsignedTestnetPaymentBatch(source, `recipient,amount,asset\n${destination},1,USD:${issuer}`, { now, fetchImpl: reads((a, address) => address === destination ? { ...a, balances: a.balances.slice(0, 1) } : a) });
  assert.equal(issued.ok, false);
  if (!issued.ok) assert.equal(issued.issues[0].rowNumber, 2);
});

test("complete-operation deadline bounds stalled fetch and JSON reads, and cancellation", async () => {
  const start = Date.now();
  for (const fetchImpl of [async () => new Promise<Response>(() => {}), async () => ({ ok: true, json: () => new Promise(() => {}) }) as Response]) {
    assert.equal((await buildUnsignedTestnetPaymentBatch(source, csv, { fetchImpl, timeoutMs: 25 })).ok, false);
  }
  assert.ok(Date.now() - start < 2000);
  const controller = new AbortController(); controller.abort();
  assert.equal((await buildUnsignedTestnetPaymentBatch(source, csv, { fetchImpl: reads(), signal: controller.signal })).ok, false);
});

function ledgerFetch(f: Awaited<ReturnType<typeof fixture>>, kind: "verified" | "failed" | "mismatched" | "duplicate"): typeof fetch {
  return async input => {
    const url = String(input), hash = f.attempt.transactionHash;
    if (url.endsWith(`/transactions/${hash}`)) return json({ hash, successful: kind !== "failed", source_account: source, ledger: 123, created_at: time.toISOString(), operation_count: 3 });
    return json({ _embedded: { records: f.preview.rows.map((row, i) => ({ id: kind === "duplicate" ? "1" : String(i + 1), transaction_hash: hash, transaction_successful: true, source_account: source, from: source, to: row.destination, type: "payment", amount: kind === "mismatched" && i === 0 ? "9" : row.amount, asset_type: "native" })) } });
  };
}

test("recovery is read-only; original exact hash is checked before any identical-envelope retry", async () => {
  const f = await fixture();
  let posts = 0, accepted = false;
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input); calls.push(`${init?.method ?? "GET"} ${url}`);
    if (init?.method === "POST") {
      posts++; accepted = true;
      assert.equal(new URLSearchParams(String(init.body)).get("tx"), f.signedXdr);
      assert.equal(readTestnetPaymentBatchAttempt(f.store, source).status, "stored");
      assert.equal(JSON.parse(f.store.getItem(paymentBatchAttemptStorageKey(source))!).broadcastRequested, true);
      throw Error("response lost after acceptance");
    }
    return accepted && url.includes("/transactions/") ? ledgerFetch(f, "verified")(input, init) : reads()(input, init);
  };
  const common = { storage: f.store, source, now, withLock: lock, fetchImpl };
  assert.equal((await reconcilePersistedTestnetPaymentBatchAttempt(common)).status, "pending"); assert.equal(posts, 0);
  f.store.setItem("feyo.testnet.network-epoch.v1", JSON.stringify({ version: 1, networkPassphrase: "Test SDF Network ; September 2015", highestLedger: 1, observedAt: "2100-01-01T00:00:00Z", resetDetectedAt: "2100-01-01T00:00:00Z" }));
  const preReset = await submitPersistedTestnetPaymentBatchAttempt({ ...common, confirmWallet: async () => true });
  assert.equal(preReset.status, "blocked"); assert.match(preReset.status === "blocked" ? preReset.message : "", /before the reset/); assert.equal(posts, 0);
  f.store.removeItem("feyo.testnet.network-epoch.v1"); calls.length = 0;
  const first = await submitPersistedTestnetPaymentBatchAttempt({ ...common, confirmWallet: async () => true });
  assert.equal(first.status, "verified"); assert.equal(posts, 1);
  assert.equal(calls[0], `GET https://horizon-testnet.stellar.org/transactions/${f.attempt.transactionHash}`);
  assert.equal((await submitPersistedTestnetPaymentBatchAttempt({ ...common, confirmWallet: async () => true })).status, "verified");
  assert.equal(posts, 1);
  assert.equal(await clearResolvedTestnetPaymentBatchAttempt(f.store, source, { ...first }, { withLock: lock }), false);
  assert.equal(await clearResolvedTestnetPaymentBatchAttempt(f.store, source, first, { withLock: lock }), true);
});

test("uncertain provider errors, stalled body, wallet change and concurrent storage change never POST or clear", async () => {
  for (const mode of ["503", "body", "wallet", "tab", "claim"] as const) {
    const f = await fixture(); let posts = 0, confirms = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      if (init?.method === "POST") { posts++; return json({}); }
      if (String(input).includes("/transactions/") && mode === "503") return json({}, 503);
      if (String(input).includes("/transactions/") && mode === "body") return { status: 200, ok: true, json: () => new Promise(() => {}) } as Response;
      return reads()(input, init);
    };
    const result = await submitPersistedTestnetPaymentBatchAttempt({ storage: f.store, source, now, withLock: lock, timeoutMs: 25, fetchImpl, confirmWallet: async () => {
      confirms++;
      if (mode === "tab" && confirms === 2) f.store.setItem(paymentBatchAttemptStorageKey(source), "changed in another tab");
      if (mode === "claim") f.store.setItem(claimAttemptStorageKey(source), "unresolved");
      return mode !== "wallet";
    } });
    assert.ok(result.status === "pending" || result.status === "blocked"); assert.equal(posts, 0);
    assert.equal(await clearResolvedTestnetPaymentBatchAttempt(f.store, source, "failed", { withLock: lock }), false);
  }
});

test("caller flags, copied evidence and mismatches never authorize clearing; expiry needs a finite later ledger and repeated 404", async () => {
  const f = await fixture();
  for (const kind of ["mismatched", "duplicate"] as const) {
    const result = await reconcilePersistedTestnetPaymentBatchAttempt({ storage: f.store, source, now, withLock: lock, fetchImpl: ledgerFetch(f, kind) });
    assert.equal(result.status, kind === "mismatched" ? "mismatched" : "pending");
    assert.equal(await clearResolvedTestnetPaymentBatchAttempt(f.store, source, result, { withLock: lock }), false);
  }
  for (const closedAt of ["invalid", "2026-12-19T12:04:00Z", "2026-12-19T12:06:00Z"]) {
    let lookups = 0;
    const result = await reconcilePersistedTestnetPaymentBatchAttempt({ storage: f.store, source, now: () => new Date("2026-12-19T12:07:00Z"), withLock: lock, fetchImpl: async input => {
      if (String(input).includes("/transactions/")) { lookups++; return json({}, 404); }
      return json({ _embedded: { records: [{ sequence: 123, closed_at: closedAt }] } });
    } });
    assert.equal(result.status, closedAt.endsWith("06:00Z") ? "expired" : "pending");
    if (result.status === "expired") {
      assert.equal(lookups, 2);
      assert.equal(await clearResolvedTestnetPaymentBatchAttempt(f.store, source, JSON.parse(JSON.stringify(result)), { withLock: lock }), false);
      assert.equal(await clearResolvedTestnetPaymentBatchAttempt(f.store, source, result, { withLock: lock }), true);
    }
  }
});

test("a prior resolution cannot clear a replacement attempt; verified and failed outcomes bind the current identity", async () => {
  const f = await fixture();
  const outcome = await reconcilePersistedTestnetPaymentBatchAttempt({ storage: f.store, source, now, withLock: lock, fetchImpl: ledgerFetch(f, "failed") });
  assert.equal(outcome.status, "failed");
  const raw = JSON.parse(f.store.getItem(paymentBatchAttemptStorageKey(source))!);
  raw.attemptId += "replacement"; f.store.setItem(paymentBatchAttemptStorageKey(source), JSON.stringify(raw));
  assert.equal(await clearResolvedTestnetPaymentBatchAttempt(f.store, source, outcome, { withLock: lock }), false);
});

test("failed transactions with another source never resolve the expected batch", async () => {
  const f = await fixture();
  const result = await verifyTestnetPaymentBatch({ network: "testnet", transactionHash: f.attempt.transactionHash, source, rows: f.preview.rows }, { client: createTestnetHorizonVerificationClient({ fetchImpl: async () => json({ hash: f.attempt.transactionHash, successful: false, source_account: destination, ledger: 123, created_at: time.toISOString(), operation_count: 3 }) }) });
  assert.equal(result.status, "mismatched");
});

test("v4 signed batch backup restores exactly and refuses classic/claim conflicts and stale previews", async () => {
  const f = await fixture(), password = "fixture-password-only";
  const file = await exportBackup(f.store, password), target = storage();
  const locks = { request: async (_name: string, _options: unknown, work: () => unknown) => work() } as unknown as LockManager;
  const plan = await previewRestore(file, password, target);
  assert.equal(plan.entries.length, 1);
  assert.equal(await applyRestore(plan, target, locks), 1);
  assert.equal(target.getItem(paymentBatchAttemptStorageKey(source)), f.store.getItem(paymentBatchAttemptStorageKey(source)));
  for (const other of [paymentAttemptStorageKey(source), claimAttemptStorageKey(source)]) {
    const conflict = storage(); conflict.setItem(other, "unresolved");
    assert.equal((await previewRestore(file, password, conflict)).entries[0].action, "blocked");
    const stale = storage(), stalePlan = await previewRestore(file, password, stale);
    stale.setItem(other, "unresolved"); await assert.rejects(applyRestore(stalePlan, stale, locks));
    assert.equal(stale.getItem(paymentBatchAttemptStorageKey(source)), null);
  }
});
