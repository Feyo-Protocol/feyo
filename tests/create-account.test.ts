import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { createVerifiedTestnetReceipt } from "../src/lib/payments/receipt";
import { receiptFragment } from "../src/lib/payments/receipt-link";
import { createPaymentIntent } from "../src/lib/payments/intent";
import {
  persistSignedTestnetPaymentAttempt,
  readTestnetPaymentAttempt,
  submitPersistedTestnetPaymentAttempt,
} from "../src/lib/stellar/payment-attempt";
import {
  buildUnsignedTestnetPaymentPreview,
  confirmUnsignedPaymentReview,
  decodeUnsignedTestnetPaymentXdr,
} from "../src/lib/stellar/payment-preview";
import {
  verifyTestnetPayment,
  type ExpectedTestnetPayment,
  type TestnetHorizonVerificationClient,
} from "../src/lib/stellar/payment-verification";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";

const signer = Keypair.random();
const source = signer.publicKey();
const newAccount = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const now = new Date("2026-12-21T12:00:00Z");
const HASH = "cd".repeat(32);

function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

function intent(amount: string, destination = newAccount) {
  const suffix = amount.replace(/\D/g, "");
  const result = createPaymentIntent({
    intentId: `pi_create_account_${suffix}`, idempotencyKey: `create-account-key-${suffix}`,
    createdAt: now.toISOString(), destination, amount,
    asset: { type: "native", code: "XLM" }, network: "testnet",
  });
  assert.ok(result.ok);
  return result.intent;
}

function previewFetch(destinationExists: boolean, baseReserve = 10000000) {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(`/accounts/${source}`)) return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
    if (url.endsWith(`/accounts/${newAccount}`)) return destinationExists
      ? new Response(JSON.stringify({ account_id: newAccount, data: {} }), { status: 200 })
      : new Response(null, { status: 404 });
    if (url.endsWith("/fee_stats")) return new Response(JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }), { status: 200 });
    if (url.includes("/ledgers?order=desc")) return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 1000, base_reserve_in_stroops: baseReserve }] } }), { status: 200 });
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
}

async function savedCreateAttempt(amount: string) {
  const store = storage();
  const built = await buildUnsignedTestnetPaymentPreview(source, intent(amount), {
    operationType: "create_account", now: () => now, fetchImpl: previewFetch(false),
  });
  assert.ok(built.ok, JSON.stringify(!built.ok && built.error));
  const review = confirmUnsignedPaymentReview(built.preview, { acknowledged: true, now: () => now });
  assert.ok(review.ok);
  const tx = TransactionBuilder.fromXDR(built.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(tx instanceof Transaction);
  tx.sign(signer);
  const saved = await persistSignedTestnetPaymentAttempt(review.review, tx.toXDR(), {
    storage: store, now: () => now, withLock: async (_name, work) => work(),
  });
  assert.ok(saved.ok);
  return { attempt: saved.attempt, store, built: built.preview };
}

test("preview explicitly creates an account, refuses an under-minimum balance and never switches silently", async () => {
  const created = await buildUnsignedTestnetPaymentPreview(source, intent("2"), {
    operationType: "create_account", now: () => now, fetchImpl: previewFetch(false),
  });
  assert.ok(created.ok);
  assert.equal(created.preview.operationType, "create_account");
  assert.equal(created.preview.baseReserveStroops, "10000000");
  assert.equal(created.preview.minimumBalanceStroops, "20000000");
  const decoded = decodeUnsignedTestnetPaymentXdr(created.preview.unsignedXdr);
  assert.ok(decoded.ok);
  assert.equal(decoded.value.operationType, "create_account");

  const tooLow = await buildUnsignedTestnetPaymentPreview(source, intent("1"), {
    operationType: "create_account", now: () => now, fetchImpl: previewFetch(false),
  });
  assert.ok(!tooLow.ok);
  assert.equal(tooLow.error.code, "below_minimum_balance");
  assert.match(tooLow.error.message, /2 XLM/);

  const existing = await buildUnsignedTestnetPaymentPreview(source, intent("2"), {
    operationType: "create_account", now: () => now, fetchImpl: previewFetch(true),
  });
  assert.ok(!existing.ok);
  assert.equal(existing.error.code, "destination_already_exists");

  const ordinary = await buildUnsignedTestnetPaymentPreview(source, intent("2"), {
    now: () => now, fetchImpl: previewFetch(false),
  });
  assert.ok(!ordinary.ok);
  assert.equal(ordinary.error.code, "unfunded_destination");
});

test("saved account creation reads back as v6 and rejects a classic payment envelope", async () => {
  const { attempt, store } = await savedCreateAttempt("2");
  assert.equal(attempt.version, 6);
  assert.equal(attempt.operationType, "create_account");
  const loaded = readTestnetPaymentAttempt(store, source);
  assert.equal(loaded.status, "stored");
  if (loaded.status === "stored") assert.equal(loaded.attempt.operationType, "create_account");

  const payment = await buildUnsignedTestnetPaymentPreview(source, intent("2"), {
    now: () => now,
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/accounts/${source}`)) return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
      if (url.endsWith(`/accounts/${newAccount}`)) return new Response(JSON.stringify({ account_id: newAccount, data: {} }), { status: 200 });
      if (url.endsWith("/fee_stats")) return new Response(JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }), { status: 200 });
      throw Error(`Unexpected URL ${url}`);
    }) as typeof fetch,
  });
  assert.ok(payment.ok);
  assert.equal(payment.preview.operationType, "payment");
});

test("broadcast refuses an account that appeared after preview and sends no POST", async () => {
  const { attempt, store } = await savedCreateAttempt("2");
  const posts: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions` && init?.method === "POST") { posts.push("posted"); return new Response(JSON.stringify({ hash: attempt.transactionHash }), { status: 200 }); }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${newAccount}`) return new Response(JSON.stringify({ account_id: newAccount, data: {} }), { status: 200 });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}`) return new Response(null, { status: 404 });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return new Response(JSON.stringify({ account_id: source, thresholds: { med_threshold: 1 }, signers: [{ key: source, type: "ed25519_public_key", weight: 1 }], sequence: "10", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }] }), { status: 200 });
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
  const outcome = await submitPersistedTestnetPaymentAttempt(attempt, {
    storage: store, confirmWallet: async () => true, fetchImpl, now: () => now,
    withLock: async (_name, work) => work(),
  });
  assert.equal(outcome.status, "blocked");
  assert.equal(posts.length, 0);
  assert.match(outcome.status === "blocked" ? outcome.message : "", /fresh payment preview/);
});

function verificationClient(operation: unknown): TestnetHorizonVerificationClient {
  return {
    horizonUrl: STELLAR_TESTNET_HORIZON_URL,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    getTransaction: async () => new Response(JSON.stringify({ hash: HASH, ledger: 123, successful: true, created_at: now.toISOString(), source_account: source, operation_count: 1 }), { status: 200 }),
    getOperations: async () => new Response(JSON.stringify({ _embedded: { records: [operation] } }), { status: 200 }),
  };
}

const createOperation = {
  id: "77", transaction_hash: HASH, transaction_successful: true, source_account: source,
  type: "create_account", account: newAccount, starting_balance: "2.0000000",
};
const paymentOperation = {
  id: "78", transaction_hash: HASH, transaction_successful: true, source_account: source,
  type: "payment", from: source, to: newAccount, amount: "2.0000000", asset_type: "native",
};
const expectedCreation: ExpectedTestnetPayment = {
  network: "testnet", transactionHash: HASH, source, destination: newAccount,
  amountStroops: BigInt(20_000_000), asset: { type: "native", code: "XLM" }, operationType: "create_account",
};

test("verification matches create_account exactly and never accepts a payment as evidence", async () => {
  const created = await verifyTestnetPayment(expectedCreation, { client: verificationClient(createOperation) });
  assert.equal(created.status, "verified");
  if (created.status === "verified") {
    assert.equal(created.evidence.operationType, "create_account");
    assert.equal(created.evidence.destination, newAccount);
  }
  const paymentAsCreation = await verifyTestnetPayment(expectedCreation, { client: verificationClient(paymentOperation) });
  assert.equal(paymentAsCreation.status, "mismatched");
  if (paymentAsCreation.status === "mismatched") assert.ok(paymentAsCreation.mismatches.includes("operation_type"));

  const creationAsPayment = await verifyTestnetPayment({ ...expectedCreation, operationType: "payment" }, { client: verificationClient(createOperation) });
  assert.equal(creationAsPayment.status, "mismatched");
  if (creationAsPayment.status === "mismatched") assert.ok(creationAsPayment.mismatches.includes("operation_type"));
});

test("account-creation evidence refuses an inconsistent funder", async () => {
  const result = await verifyTestnetPayment(expectedCreation, { client: verificationClient({ ...createOperation, funder: newAccount }) });
  assert.equal(result.status, "malformed");
});

test("a verified account-creation receipt never becomes a classic-payment version-1 link", async () => {
  const result = await verifyTestnetPayment(expectedCreation, { client: verificationClient(createOperation) });
  assert.equal(result.status, "verified");
  if (result.status !== "verified") return;
  const receipt = createVerifiedTestnetReceipt(result.evidence);
  assert.ok(receipt);
  assert.equal(receiptFragment(receipt), null);
});

test("classic memo support never silently changes the v6 account-creation format", async () => {
  const result = await buildUnsignedTestnetPaymentPreview(source, { ...intent("2"), memo: { type: "text", value: "reviewed memo" } }, {
    operationType: "create_account", now: () => now, fetchImpl: previewFetch(false),
  });
  assert.ok(!result.ok && result.error.code === "invalid_request");
});
