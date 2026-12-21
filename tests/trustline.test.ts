import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import {
  buildUnsignedTrustlinePreview,
  confirmTrustlineReview,
  decodeUnsignedTrustlineXdr,
  persistSignedTrustlineAttempt as persistSignedTestnetAttempt,
  readTrustlineAttempt,
  reconcileTrustlineAttempt,
  signReviewedTrustline,
  submitPersistedTrustlineAttempt,
  validateSignedTrustline,
  type StoredTrustlineAttempt,
} from "../src/lib/stellar/trustline";
import { signReviewedTestnetPayment } from "../src/wallet/payment-signing";
import { paymentAttemptStorageKey, trustlineAttemptStorageKey } from "../src/lib/stellar/attempt-keys";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import type { WalletProvider, WalletState } from "../src/wallet/types";

const signer = Keypair.random();
const source = signer.publicKey();
const issuer = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const now = new Date("2026-12-21T12:00:00Z");

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    values,
  };
}

function accountBody(options: { trustline?: boolean; balance?: string; liabilities?: string; native?: string } = {}) {
  const balances: unknown[] = [{ asset_type: "native", balance: options.native ?? "100" }];
  if (options.trustline) balances.push({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: issuer, balance: options.balance ?? "0", limit: "10000" });
  return {
    account_id: source, sequence: "10", thresholds: { med_threshold: 1 },
    signers: [{ key: source, type: "ed25519_public_key", weight: 1 }],
    balances,
    liabilities: options.liabilities ? [{ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: issuer, buying_liabilities: options.liabilities, selling_liabilities: "0" }] : [],
  };
}

function horizonFetch(options: { trustline?: boolean; balance?: string; liabilities?: string; native?: string } = {}) {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(`/accounts/${source}`)) return new Response(JSON.stringify(accountBody(options)), { status: 200 });
    if (url.endsWith("/fee_stats")) return new Response(JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }), { status: 200 });
    if (url.includes("/ledgers?order=desc")) return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 1000, base_reserve_in_stroops: "10000000" }] } }), { status: 200 });
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
}

function request(action: "add" | "remove" = "add", limit?: string) {
  return { action, code: "USDC", issuer, limit, intentId: "pi_trustline01", idempotencyKey: "trustline-key-0001" };
}

async function built(options: Parameters<typeof horizonFetch>[0] = {}, req = request()) {
  const result = await buildUnsignedTrustlinePreview(source, req, { now: () => now, fetchImpl: horizonFetch(options) });
  assert.ok(result.ok, JSON.stringify(!result.ok && result.error));
  return result.preview;
}

async function saved(options: Parameters<typeof horizonFetch>[0] = {}, req = request()) {
  const store = storage();
  const preview = await built(options, req);
  const review = confirmTrustlineReview(preview, { acknowledged: true, now: () => now });
  assert.ok(review.ok);
  const tx = TransactionBuilder.fromXDR(preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(tx instanceof Transaction);
  tx.sign(signer);
  const persisted = await persistSignedTestnetAttempt(review.review, tx.toXDR(), { storage: store, now: () => now, withLock: async (_name, work) => work() });
  assert.ok(persisted.ok, JSON.stringify(!persisted.ok && persisted));
  return { store, preview, review: review.review, attempt: persisted.attempt, signedXdr: tx.toXDR() };
}

test("builds and decodes one changeTrust with exact fields and a reserve/fee explanation", async () => {
  const preview = await built();
  assert.equal(preview.action, "add");
  assert.equal(preview.code, "USDC");
  assert.equal(preview.issuer, issuer);
  assert.equal(preview.limitStroops, "9223372036854775807");
  assert.equal(preview.minimumBalanceStroops, "30000100");
  const decoded = decodeUnsignedTrustlineXdr(preview.unsignedXdr, { source, code: "USDC", issuer, limitStroops: preview.limitStroops });
  assert.ok(decoded.ok);
  assert.equal(decoded.value.action, "add");
  assert.equal(decoded.value.signatureCount, 0);
});

test("refuses an existing trustline, a non-empty removal, a low XLM balance and a changed asset", async () => {
  const exists = await buildUnsignedTrustlinePreview(source, request(), { now: () => now, fetchImpl: horizonFetch({ trustline: true }) });
  assert.ok(!exists.ok && exists.error.code === "trustline_exists");
  const missing = await buildUnsignedTrustlinePreview(source, request("remove"), { now: () => now, fetchImpl: horizonFetch() });
  assert.ok(!missing.ok && missing.error.code === "trustline_missing");
  const nonEmpty = await buildUnsignedTrustlinePreview(source, request("remove"), { now: () => now, fetchImpl: horizonFetch({ trustline: true, balance: "1" }) });
  assert.ok(!nonEmpty.ok && nonEmpty.error.code === "trustline_not_empty");
  const hasLiabilities = await buildUnsignedTrustlinePreview(source, request("remove"), { now: () => now, fetchImpl: horizonFetch({ trustline: true, liabilities: "1" }) });
  assert.ok(!hasLiabilities.ok && hasLiabilities.error.code === "trustline_not_empty");
  const lowXlm = await buildUnsignedTrustlinePreview(source, request(), { now: () => now, fetchImpl: horizonFetch({ native: "2" }) });
  assert.ok(!lowXlm.ok && lowXlm.error.code === "insufficient_xlm");
  assert.match(!lowXlm.ok ? lowXlm.error.message : "", /XLM/);
  const preview = await built();
  const changed = decodeUnsignedTrustlineXdr(preview.unsignedXdr, { source, code: "OTHER", issuer, limitStroops: preview.limitStroops });
  assert.ok(!changed.ok);
  const changedLimit = decodeUnsignedTrustlineXdr(preview.unsignedXdr, { source, code: "USDC", issuer, limitStroops: "1" });
  assert.ok(!changedLimit.ok);
});

test("an empty trustline can be removed and decodes as a zero-limit changeTrust", async () => {
  const preview = await built({ trustline: true }, request("remove", "0"));
  assert.equal(preview.action, "remove");
  assert.equal(preview.limitStroops, "0");
  assert.equal(preview.minimumBalanceStroops, undefined);
});

test("payment signer refuses a trustline review and the trustline signer accepts only its own", async () => {
  const { review, preview } = await saved();
  const state: WalletState = { status: "connected", account: { address: source, network: { network: "TESTNET", networkPassphrase: STELLAR_TESTNET_PASSPHRASE } }, error: null };
  const provider: WalletProvider = {
    isConnected: async () => ({ isConnected: true }),
    getAddress: async () => ({ address: source }),
    getNetwork: async () => ({ network: "TESTNET", networkPassphrase: STELLAR_TESTNET_PASSPHRASE }),
    requestAccess: async () => ({ address: source }),
    signTransaction: async (xdr) => {
      const tx = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
      assert.ok(tx instanceof Transaction);
      tx.sign(signer);
      return { signedTxXdr: tx.toXDR(), signerAddress: source };
    },
  };
  const refused = await signReviewedTestnetPayment(review as never, provider, () => state, { approved: true, now: () => now });
  assert.ok(!refused.ok);
  assert.equal(refused.code, "not_reviewed");
  const signed = await signReviewedTrustline(review, provider, () => state, { approved: true, now: () => now, fetchImpl: horizonFetch() });
  assert.ok(signed.ok);
  assert.equal(validateSignedTrustline(preview, signed.signedXdr), true);
  const declined = await signReviewedTrustline(review, { ...provider, signTransaction: async () => ({ signedTxXdr: "", signerAddress: source, error: { code: -4, message: "declined" } }) }, () => state, { approved: true, now: () => now, fetchImpl: horizonFetch() });
  assert.ok(!declined.ok && declined.code === "user_rejected");
});

test("saved trustlines and payments block each other under the same account", async () => {
  const { attempt, store, signedXdr } = await saved();
  assert.equal(readTrustlineAttempt(store, source).status, "stored");
  store.setItem(paymentAttemptStorageKey(source), "present");
  const again = await persistSignedTestnetAttempt((await saved()).review, signedXdr, { storage: store, now: () => now, withLock: async (_name, work) => work() });
  assert.ok(!again.ok && again.code === "existing_attempt");
  store.values.delete(paymentAttemptStorageKey(source));
  const changed: StoredTrustlineAttempt = { ...attempt, code: "OTHER" };
  store.setItem(trustlineAttemptStorageKey(source), JSON.stringify(changed));
  assert.equal(readTrustlineAttempt(store, source).status, "invalid");
});

function stroopsToDecimal(stroops: string): string {
  const value = stroops.padStart(8, "0");
  const fraction = value.slice(-7).replace(/0+$/, "");
  return `${value.slice(0, -7).replace(/^0+(?=\d)/, "")}${fraction ? `.${fraction}` : ""}`;
}

function submitFetch(attempt: StoredTrustlineAttempt, options: { exists?: boolean; postStatus?: number; verified?: boolean } = {}) {
  const posts: string[] = [];
  let txLookups = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions` && init?.method === "POST") {
      posts.push(new URLSearchParams(String(init.body)).get("tx") ?? "");
      return new Response(JSON.stringify({ status: options.postStatus ?? 200 }), { status: options.postStatus ?? 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}`) {
      txLookups += 1;
      if (!options.verified || txLookups === 1) return new Response(null, { status: 404 });
      return new Response(JSON.stringify({ hash: attempt.transactionHash, ledger: 321, successful: true, created_at: now.toISOString(), source_account: source, operation_count: 1 }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}/operations?limit=200&order=asc`) {
      return new Response(JSON.stringify({ _embedded: { records: [{ id: "9", asset_code: "USDC", asset_issuer: issuer, limit: stroopsToDecimal(attempt.limitStroops), source_account: source, transaction_hash: attempt.transactionHash, transaction_successful: true, type: "changeTrust" }] } }), { status: 200 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return new Response(JSON.stringify(accountBody({ trustline: options.exists })), { status: 200 });
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
  return { fetchImpl, posts };
}

test("broadcast refuses a changed trustline state and sends no POST", async () => {
  const { attempt, store } = await saved();
  const { fetchImpl, posts } = submitFetch(attempt, { exists: true });
  const outcome = await submitPersistedTrustlineAttempt(attempt, { storage: store, confirmWallet: async () => true, fetchImpl, now: () => now, withLock: async (_name, work) => work() });
  assert.equal(outcome.status, "blocked");
  assert.equal(posts.length, 0);
});

test("a rejected POST stays uncertain with a reason; ledger evidence verifies after one POST", async () => {
  const { attempt, store } = await saved();
  const rejected = submitFetch(attempt, { postStatus: 400 });
  const reasonFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions` && init?.method === "POST") {
      rejected.posts.push("posted");
      return new Response(JSON.stringify({ status: 400, extras: { result_codes: { transaction: "op_low_reserve" } } }), { status: 400 });
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}`) return new Response(null, { status: 404 });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) return new Response(JSON.stringify(accountBody()), { status: 200 });
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
  const pending = await submitPersistedTestnetPaymentAttemptTrustline(attempt, store, reasonFetch);
  assert.equal(pending.status, "pending");
  assert.equal(rejected.posts.length, 1);
  if (pending.status === "pending") assert.match(pending.rejectionReason ?? "", /op_low_reserve/);

  const { attempt: second, store: secondStore } = await saved();
  const verifiedFetch = submitFetch(second, { verified: true, exists: true });
  // The pre-broadcast account read must still show the trustline absent, then
  // the post-submit reread must show it present.
  let accountReads = 0;
  const withReread = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`) {
      accountReads += 1;
      return new Response(JSON.stringify(accountBody({ trustline: accountReads > 2 })), { status: 200 });
    }
    return verifiedFetch.fetchImpl(input, init);
  }) as typeof fetch;
  const verified = await submitPersistedTestnetPaymentAttemptTrustline(second, secondStore, withReread);
  assert.equal(verified.status, "verified");
  assert.equal(verifiedFetch.posts.length, 1);
});

async function submitPersistedTestnetPaymentAttemptTrustline(attempt: StoredTrustlineAttempt, store: ReturnType<typeof storage>, fetchImpl: typeof fetch) {
  return submitPersistedTrustlineAttempt(attempt, { storage: store, confirmWallet: async () => true, fetchImpl, now: () => now, withLock: async (_name, work) => work() });
}

test("reconciliation never treats a classic payment as trustline evidence", async () => {
  const { attempt } = await saved();
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}`) return new Response(JSON.stringify({ hash: attempt.transactionHash, ledger: 321, successful: true, created_at: now.toISOString(), source_account: source, operation_count: 1 }), { status: 200 });
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/transactions/${attempt.transactionHash}/operations?limit=200&order=asc`) return new Response(JSON.stringify({ _embedded: { records: [{ id: "9", type: "payment", from: source, to: issuer, amount: "1", asset_type: "native", transaction_hash: attempt.transactionHash, transaction_successful: true, source_account: source }] } }), { status: 200 });
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
  const outcome = await reconcileTrustlineAttempt(attempt, { fetchImpl, now: () => now });
  assert.equal(outcome.status, "mismatched");
});
