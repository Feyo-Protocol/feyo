import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { createPaymentIntent } from "../src/lib/payments/intent";
import { assessIssuedAssetPaymentAccounts } from "../src/lib/stellar/issued-asset-readiness";
import { paymentAttemptStorageKey, persistSignedTestnetPaymentAttempt, readTestnetPaymentAttempt, reconcileTestnetPaymentAttempt, submitPersistedTestnetPaymentAttempt } from "../src/lib/stellar/payment-attempt";
import { buildUnsignedTestnetPaymentPreview, confirmUnsignedPaymentReview, decodeUnsignedTestnetPaymentXdr } from "../src/lib/stellar/payment-preview";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";

const signer = Keypair.random();
const source = signer.publicKey();
const destination = Keypair.random().publicKey();
const issuer = Keypair.random().publicKey();
const wrongIssuer = Keypair.random().publicKey();
const asset = { type: "issued" as const, code: "TUSD", issuer };
const now = new Date("2026-12-05T10:00:00Z");

const sourceAccount = (overrides: Record<string, unknown> = {}) => ({
  account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [
    { asset_type: "native", balance: "100", selling_liabilities: "0" },
    { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "20", limit: "100", is_authorized: true, selling_liabilities: "1" },
  ], ...overrides,
});
const destinationAccount = (overrides: Record<string, unknown> = {}) => ({
  account_id: destination, data: {}, balances: [
    { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "5", limit: "100", is_authorized: true, buying_liabilities: "2" },
  ], ...overrides,
});
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    values,
  };
}

test("issued asset preflight requires exact authorized trustlines, available balance and destination capacity", () => {
  const check = (sourceBody: unknown, destinationBody: unknown) =>
    assessIssuedAssetPaymentAccounts(sourceBody, destinationBody, source, destination, asset, "10000000", "100", "5000000");
  assert.equal(check(sourceAccount(), destinationAccount()).ok, true);
  assert.equal(check(sourceAccount({ balances: [
    { asset_type: "native", balance: "100", selling_liabilities: "0" },
    { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: wrongIssuer, balance: "20", limit: "100", is_authorized: true },
  ] }), destinationAccount()).ok, false);
  assert.equal(check(sourceAccount(), destinationAccount({ balances: [] })).ok, false);
  assert.equal(check(sourceAccount(), destinationAccount({ balances: [
    { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "5", limit: "100", is_authorized: false },
  ] })).ok, false);
  assert.equal(check(sourceAccount({ balances: [
    { asset_type: "native", balance: "100", selling_liabilities: "0" },
    { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "10", limit: "100", is_authorized: true, selling_liabilities: "10" },
  ] }), destinationAccount()).ok, false);
  assert.equal(check(sourceAccount(), destinationAccount({ balances: [
    { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "99.0000001", limit: "100", is_authorized: true },
  ] })).ok, false);
  assert.equal(check(sourceAccount({ balances: [
    { asset_type: "native", balance: "0.0000001", selling_liabilities: "0" },
    { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "20", limit: "100", is_authorized: true },
  ] }), destinationAccount()).ok, false);
  assert.equal(assessIssuedAssetPaymentAccounts(sourceAccount(), destinationAccount(), source, destination, { ...asset, issuer: source }, "10000000", "100", "5000000").ok, false);
  const exactNativeFee = sourceAccount({ balances: [
    { asset_type: "native", balance: "1.0000100", selling_liabilities: "0" },
    { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "20", limit: "100", is_authorized: true },
  ] });
  const oneStroopShort = sourceAccount({ balances: [
    { asset_type: "native", balance: "1.0000099", selling_liabilities: "0" },
    { asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: issuer, balance: "20", limit: "100", is_authorized: true },
  ] });
  assert.equal(assessIssuedAssetPaymentAccounts(exactNativeFee, destinationAccount(), source, destination, asset, "10000000", "100", "5000000").ok, true);
  assert.equal(assessIssuedAssetPaymentAccounts(oneStroopShort, destinationAccount(), source, destination, asset, "10000000", "100", "5000000").ok, false);
});

test("five-character issued asset keeps its code and issuer in the Testnet preview XDR", async () => {
  const fiveCharacterAsset = { type: "issued" as const, code: "FEYOT", issuer };
  const trustline = { asset_type: "credit_alphanum12", asset_code: "FEYOT", asset_issuer: issuer,
    balance: "10", limit: "100", is_authorized: true, selling_liabilities: "0", buying_liabilities: "0" };
  const sender = sourceAccount({ balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }, trustline] });
  const receiver = destinationAccount({ balances: [{ ...trustline, balance: "0" }] });
  assert.equal(assessIssuedAssetPaymentAccounts(sender, receiver, source, destination, fiveCharacterAsset, "10000000", "100", "5000000").ok, true);
  const intent = createPaymentIntent({ intentId: "pi_fivechar01", idempotencyKey: "five-character-asset",
    createdAt: now.toISOString(), destination, amount: "1", asset: fiveCharacterAsset, network: "testnet" });
  assert.ok(intent.ok);
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return response(sender);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`) return response(receiver);
    if (url.endsWith("/fee_stats")) return response({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } });
    if (url.endsWith("/ledgers?order=desc&limit=1")) return response({ _embedded: { records: [{ sequence: 654321, base_reserve_in_stroops: 5_000_000 }] } });
    throw Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;
  const built = await buildUnsignedTestnetPaymentPreview(source, intent.intent, { fetchImpl, now: () => now });
  assert.ok(built.ok, JSON.stringify(!built.ok && built.error));
  const decoded = decodeUnsignedTestnetPaymentXdr(built.preview.unsignedXdr);
  assert.ok(decoded.ok, JSON.stringify(!decoded.ok && decoded.error));
  assert.deepEqual(decoded.value.asset, fiveCharacterAsset);
  assert.equal(decoded.value.amountStroops, "10000000");
});

test("issued asset flow keeps issuer identity through review, saved attempt, submission and independent receipt evidence", async () => {
  const intent = createPaymentIntent({ intentId: "pi_issuedtest01", idempotencyKey: "issued-idempotency-01", createdAt: now.toISOString(),
    destination, amount: "1", asset, network: "testnet" });
  assert.ok(intent.ok);
  const posts: string[] = [];
  let recipient = destinationAccount();
  let operationIssuer = issuer;
  let hash = "";
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return response(sourceAccount());
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${destination}`) return response(recipient);
    if (url.endsWith("/fee_stats")) return response({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } });
    if (url.endsWith("/ledgers?order=desc&limit=1")) return response({ _embedded: { records: [{ sequence: 654321, base_reserve_in_stroops: 5_000_000 }] } });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${hash}`) return posts.length ? response({ hash, ledger: 123, successful: true, created_at: now.toISOString(), source_account: source, operation_count: 1 }) : new Response(null, { status: 404 });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${hash}/operations?limit=200&order=asc`) return response({ _embedded: { records: [{ id: "456", transaction_hash: hash, transaction_successful: true, type: "payment", source_account: source, from: source, to: destination, amount: "1.0000000", asset_type: "credit_alphanum4", asset_code: "TUSD", asset_issuer: operationIssuer }] } });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions` && init?.method === "POST") { posts.push(String(init.body)); return response({ hash }); }
    throw Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  const built = await buildUnsignedTestnetPaymentPreview(source, intent.intent, { fetchImpl, now: () => now });
  assert.ok(built.ok, JSON.stringify(!built.ok && built.error));
  assert.deepEqual(built.preview.asset, asset);
  assert.equal(confirmUnsignedPaymentReview({ ...built.preview, asset: { ...asset, issuer: wrongIssuer } }, { acknowledged: true, now: () => now }).ok, false);
  const review = confirmUnsignedPaymentReview(built.preview, { acknowledged: true, now: () => now });
  assert.ok(review.ok);
  const transaction = TransactionBuilder.fromXDR(built.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(transaction instanceof Transaction);
  transaction.sign(signer);
  const store = storage();
  const persisted = await persistSignedTestnetPaymentAttempt(review.review, transaction.toXDR(), { storage: store, now: () => now, withLock: async (_name, work) => work() });
  assert.ok(persisted.ok, JSON.stringify(!persisted.ok && persisted));
  const attempt = persisted.attempt;
  hash = attempt.transactionHash;
  assert.deepEqual(attempt.asset, asset);
  assert.equal(readTestnetPaymentAttempt(store, source).status, "stored");
  const original = store.getItem(paymentAttemptStorageKey(source));
  assert.ok(original);
  store.setItem(paymentAttemptStorageKey(source), JSON.stringify({ ...attempt, asset: { ...asset, issuer: wrongIssuer } }));
  assert.equal(readTestnetPaymentAttempt(store, source).status, "invalid");
  store.setItem(paymentAttemptStorageKey(source), original);

  recipient = destinationAccount({ balances: [] });
  const blocked = await submitPersistedTestnetPaymentAttempt(attempt, { storage: store, fetchImpl, now: () => now,
    confirmWallet: async () => true, withLock: async (_name, work) => work() });
  assert.equal(blocked.status, "blocked");
  assert.equal(posts.length, 0);
  recipient = destinationAccount();
  const submitted = await submitPersistedTestnetPaymentAttempt(attempt, { storage: store, fetchImpl, now: () => now,
    confirmWallet: async () => true, withLock: async (_name, work) => work() });
  assert.equal(posts.length, 1);
  assert.ok(submitted.status === "verified" || submitted.status === "pending");
  operationIssuer = wrongIssuer;
  const mismatch = await reconcileTestnetPaymentAttempt(attempt, { fetchImpl });
  assert.equal(mismatch.status, "mismatched");
  operationIssuer = issuer;
  const verified = await reconcileTestnetPaymentAttempt(attempt, { fetchImpl });
  assert.equal(verified.status, "verified");
  if (verified.status === "verified") assert.deepEqual(verified.verification.evidence.asset, asset);
});
