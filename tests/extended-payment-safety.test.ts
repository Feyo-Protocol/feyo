import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { clearExtended, persistExtendedAttempt, readExtendedAttempt, summarizePackage, summarizeExtendedAttempt, submitExtended, type ExtendedPackage } from "../src/lib/stellar/extended-payment";
import { STELLAR_TESTNET_PASSPHRASE as networkPassphrase } from "../src/lib/stellar/network";
import { paymentAttemptStorageKey } from "../src/lib/stellar/attempt-keys";

function fixture() {
  const keys = [Keypair.random(), Keypair.random(), Keypair.random()];
  const source = keys[0].publicKey(), destination = keys[2].publicKey(), at = 1800000000000;
  const tx = new TransactionBuilder(new Account(source, "10"), { fee: "100", networkPassphrase, timebounds: { minTime: at / 1000, maxTime: at / 1000 + 300 } }).addOperation(Operation.payment({ destination, asset: Asset.native(), amount: "0.1" })).build();
  const pkg: ExtendedPackage = { kind: "shared", unsignedXdr: tx.toXDR(), asset: { type: "native", code: "XLM" } };
  const copies = keys.slice(0, 2).map(key => { const signed = TransactionBuilder.fromXDR(pkg.unsignedXdr, networkPassphrase); assert.ok(signed instanceof Transaction); signed.sign(key); return signed.toXDR(); });
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  const state = { posts: 0, reads: 0, unavailable: false };
  const fetchImpl: typeof fetch = async (url, init) => {
    if (init?.method === "POST") { state.posts++; return Response.json({}); }
    state.reads++;
    const path = new URL(String(url)).pathname;
    if (path === "/accounts/" + source) return Response.json({ account_id: source, sequence: "10", thresholds: { med_threshold: 2 }, signers: keys.map(key => ({ key: key.publicKey(), weight: 1, type: "ed25519_public_key" })) });
    if (path === "/accounts/" + destination) return Response.json({ account_id: destination, data: {} });
    return Response.json({}, { status: state.unavailable ? 503 : 404 });
  };
  const lock = async <T>(_name: string, work: () => Promise<T>) => work();
  const options = { storage, fetchImpl, lock, now: () => at };
  return { pkg, copies, source, values, state, options };
}

test("cancelled wallet confirmation releases the caller and keeps the exact attempt; late approval never broadcasts", async () => {
  const f = fixture(), saved = await persistExtendedAttempt(f.pkg, f.copies, f.options);
  let confirm!: (value: boolean) => void, entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const controller = new AbortController();
  const operation = submitExtended(saved, { ...f.options, signal: controller.signal, signer: f.source, confirmWallet: () => { entered(); return new Promise<boolean>(resolve => { confirm = resolve; }); } });
  await started;
  const rejected = assert.rejects(operation, /cancelled|timed out/);
  controller.abort(); await rejected;
  assert.equal(f.state.posts, 0);
  assert.equal(readExtendedAttempt(f.options.storage, f.source).status, "stored");
  confirm(true); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.state.posts, 0);
});

test("bounded queued lock ignores a late grant and cannot save authorization after the deadline", async () => {
  const f = fixture(); let grant!: () => void;
  const queued = new Promise<void>(resolve => { grant = resolve; });
  const lock = async <T>(_name: string, work: () => Promise<T>) => { await queued; return work(); };
  await assert.rejects(persistExtendedAttempt(f.pkg, f.copies, { ...f.options, lock, timeoutMs: 20 }), /cancelled|timed out/);
  assert.equal(f.values.size, 0); assert.equal(f.state.reads, 0);
  grant(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.values.size, 0); assert.equal(f.state.reads, 0);
});

test("caller-supplied payment kind cannot change broadcast or resolution paths", async () => {
  const f = fixture(), saved = await persistExtendedAttempt(f.pkg, f.copies, f.options);
  const modified = { ...saved, pkg: { ...saved.pkg, kind: "contract" as const } };
  f.state.reads = 0;
  await assert.rejects(submitExtended(modified, { ...f.options, signer: f.source, confirmWallet: async () => true }));
  await assert.rejects(clearExtended(modified, f.options));
  assert.equal(f.state.reads, 0); assert.equal(f.state.posts, 0);
  assert.equal(readExtendedAttempt(f.options.storage, f.source).status, "stored");
});

test("a shared authorization from before a Testnet reset is never sent", async () => {
  const f = fixture(), saved = await persistExtendedAttempt(f.pkg, f.copies, f.options);
  f.values.set("feyo.testnet.network-epoch.v1", JSON.stringify({ version: 1, networkPassphrase: "Test SDF Network ; September 2015", highestLedger: 1, observedAt: "2100-01-01T00:00:00Z", resetDetectedAt: "2100-01-01T00:00:00Z" }));
  await assert.rejects(submitExtended(saved, { ...f.options, signer: f.source, confirmWallet: async () => true }), /before the reset/);
  assert.equal(f.state.posts, 0);
});

test("failed durable broadcast-intent write never sends and uncertain provider results preserve the original hash", async () => {
  const f = fixture(), saved = await persistExtendedAttempt(f.pkg, f.copies, f.options);
  const storage = { ...f.options.storage, setItem: () => { throw Error("Storage full"); } };
  await assert.rejects(submitExtended(saved, { ...f.options, storage, signer: f.source, confirmWallet: async () => true }), /Storage full/);
  assert.equal(f.state.posts, 0);
  f.state.unavailable = true;
  const outcome = await submitExtended(saved, { ...f.options, signer: f.source, confirmWallet: async () => true });
  assert.equal(outcome.status, "pending"); assert.equal(outcome.lookup, "unavailable");
  const current = readExtendedAttempt(f.options.storage, f.source); assert.equal(current.status, "stored");
  if (current.status === "stored") assert.equal(current.attempt.transactionHash, saved.transactionHash);
  assert.equal(f.state.posts, 0);
});

test("an existing classic attempt, including an invalid record, blocks a new shared authorization", async () => {
  const f = fixture(), key = paymentAttemptStorageKey(f.source);
  f.values.set(key, "existing-unresolved-record");
  await assert.rejects(persistExtendedAttempt(f.pkg, f.copies, f.options), /existing saved attempt/);
  assert.equal(f.values.size, 1); assert.equal(f.values.get(key), "existing-unresolved-record"); assert.equal(f.state.posts, 0);
});


test("saved fields remain independently decoded and available for read-only recovery after expiry", async () => {
  const f = fixture(), saved = await persistExtendedAttempt(f.pkg, f.copies, f.options);
  assert.throws(() => summarizePackage(saved.pkg, BigInt("1800000301")), /validity|time|expired/i);
  const details = summarizeExtendedAttempt(saved);
  assert.equal(details.source, f.source); assert.equal(details.amountStroops, "1000000");
  assert.equal(details.feeStroops, "100"); assert.equal(details.maxTime, "1800000300");
  const copy = JSON.parse(JSON.stringify(saved)); copy.pkg.asset = { type: "issued", code: "FAKE", issuer: f.source };
  assert.throws(() => summarizeExtendedAttempt(copy), /Asset mismatch/);
});
