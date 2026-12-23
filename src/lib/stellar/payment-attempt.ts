import { limitedJson } from "../async/bounded";
import { signerLimit } from "./signers";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { parsePaymentAmount } from "../payments/money";
import type { PaymentAsset } from "../payments/intent";
import { parsePaymentMemo, type PaymentMemo } from "../payments/memo";
import { isValidStellarPublicKey, parseStellarDestination } from "./address";
import { recheckIssuedAssetPaymentAccounts } from "./issued-asset-readiness";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "./network";
import { readTestnetSourceSequence } from "./source-sequence";
import {
  isReviewedUnsignedTestnetPayment,
  MAX_PREVIEW_FEE_STROOPS,
  samePaymentAsset,
  type ReviewedUnsignedTestnetPayment,
} from "./payment-preview";
import {
  createTestnetHorizonVerificationClient,
  verifyTestnetPaymentWithTimeout,
  type TestnetPaymentVerificationResult,
} from "./payment-verification";

import { hasOtherTestnetAttempt, paymentAttemptStorageKey } from "./attempt-keys";
import { fetchTestnetAccountBalances } from "./account-balances";
import { formatStroopsAsXlm } from "./spendable-xlm";
import { isSavedAttemptFromBeforeReset } from "./testnet-reset";
export { paymentAttemptStorageKey } from "./attempt-keys";
const HASH = /^[0-9a-f]{64}$/;
const INTEGER = /^[1-9]\d*$/;
const SUBMISSION_TIMEOUT_MS = 12_000;

/** The signed envelope is a bearer authorization until its time bound expires. */
export interface StoredTestnetPaymentAttempt {
  /** v4 binds classic memos; v6 is explicit account creation; v1-v3 stay readable. */
  version: 1 | 2 | 3 | 4 | 6;
  /** Absent only in legacy v1 records, which always represent native XLM. */
  asset?: PaymentAsset;
  /** Absent in legacy payment records, which always represent a classic payment. */
  operationType?: "payment" | "create_account";
  memo?: PaymentMemo;
  attemptId: string;
  intentId: string;
  idempotencyKey: string;
  intentFingerprint: string;
  source: string;
  destination: string;
  amountStroops: string;
  feeStroops: string;
  sequence: string;
  minTime: string;
  maxTime: string;
  transactionHash: string;
  signedXdr: string;
  createdAt: string;
  broadcastRequested: boolean;
}

export type AttemptResult =
  | { ok: true; attempt: StoredTestnetPaymentAttempt }
  | { ok: false; code: "invalid" | "storage_unavailable" | "existing_attempt"; message: string };

export type AttemptLookup =
  | { status: "empty" }
  | { status: "stored"; attempt: StoredTestnetPaymentAttempt }
  | { status: "invalid"; message: string };

export type AttemptOutcome =
  | { status: "verified"; transactionHash: string; verification: Extract<TestnetPaymentVerificationResult, { status: "verified" }> }
  | { status: "failed" | "mismatched"; transactionHash: string; verification: Extract<TestnetPaymentVerificationResult, { status: "failed" | "mismatched" }> }
  | { status: "expired"; transactionHash: string; ledger: number; message: string }
  | {
      status: "pending";
      transactionHash: string;
      lookup: "not_found" | "unavailable";
      message: string;
      /** Diagnostic only. Never changes the ledger-driven outcome status. */
      rejectionReason?: string;
      /** HTTP status of the last read, e.g. 429 for Horizon rate limiting. */
      httpStatus?: number;
    }
  | { status: "blocked"; message: string };

/** Common Horizon/Stellar codes in plain language; anything else is shown raw. */
const RESULT_CODE_SENTENCES: Record<string, string> = {
  tx_bad_seq: "Horizon reported tx_bad_seq: the account sequence did not match. An earlier send of this same transaction may already have settled, so the exact hash on the ledger decides.",
  tx_too_late: "Horizon reported tx_too_late: the signed envelope's validity window had ended.",
  tx_insufficient_fee: "Horizon reported tx_insufficient_fee: the network required a higher fee than this envelope paid.",
  tx_bad_auth: "Horizon reported tx_bad_auth: the signature was not accepted for this account.",
  tx_bad_auth_extra: "Horizon reported tx_bad_auth_extra: the transaction carried an unexpected signature.",
  tx_insufficient_weight: "Horizon reported tx_insufficient_weight: the signers did not meet the account threshold.",
  tx_failed: "Horizon reported tx_failed: the transaction was built but one operation failed.",
  tx_no_account: "Horizon reported tx_no_account: the source account was not found.",
  op_no_destination: "Horizon reported op_no_destination: the destination account does not exist.",
  op_no_trust: "Horizon reported op_no_trust: a required trustline was missing.",
  op_low_reserve: "Horizon reported op_low_reserve: the account did not hold enough XLM for the reserve.",
  op_exceeds_limit: "Horizon reported op_exceeds_limit: an issued-asset trustline limit would be exceeded.",
};

/**
 * Strictly reads `extras.result_codes` from a Horizon error body. A malformed,
 * missing or unrecognized body yields no reason and the attempt stays
 * uncertain; a rejection is never treated as settled or failed evidence.
 */
export function describeHorizonResultCodes(body: unknown): string | undefined {
  if (!isRecord(body) || !isRecord(body.extras) || !isRecord(body.extras.result_codes)) return undefined;
  const codes = body.extras.result_codes;
  const transaction = codes.transaction;
  const codePattern = /^[a-z][a-z0-9_]{1,63}$/;
  if (typeof transaction !== "string" || !codePattern.test(transaction)) return undefined;
  if (codes.operations !== undefined) {
    if (!Array.isArray(codes.operations) || codes.operations.some((item) => typeof item !== "string" || !codePattern.test(item))) {
      return undefined;
    }
  }
  const code = RESULT_CODE_SENTENCES[transaction] ?? `Horizon reported the result code ${transaction}; no ledger result was established.`;
  const operations = Array.isArray(codes.operations) ? codes.operations : [];
  return operations.length > 0 ? `${code} Operation codes: ${operations.join(", ")}.` : code;
}


function hashHex(hash: Uint8Array): string {
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function attemptAsset(attempt: StoredTestnetPaymentAttempt): PaymentAsset | null {
  if (attempt.version === 1) return attempt.asset === undefined ? { type: "native", code: "XLM" } : null;
  if (attempt.version === 6) {
    return attempt.operationType === "create_account" && isRecord(attempt.asset) &&
      attempt.asset.type === "native" && attempt.asset.code === "XLM"
      ? { type: "native", code: "XLM" } : null;
  }
  if ((attempt.version !== 2 && attempt.version !== 3 && attempt.version !== 4) || !isRecord(attempt.asset)) return null;
  if (attempt.asset.type === "native" && attempt.asset.code === "XLM") return { type: "native", code: "XLM" };
  if (attempt.asset.type === "issued" && typeof attempt.asset.code === "string" &&
    /^[A-Za-z0-9]{1,12}$/.test(attempt.asset.code) && isValidStellarPublicKey(attempt.asset.issuer)) {
    return { type: "issued", code: attempt.asset.code, issuer: attempt.asset.issuer };
  }
  return null;
}

function fingerprint(attempt: StoredTestnetPaymentAttempt, asset: PaymentAsset): string {
  const fields = [attempt.intentId, attempt.idempotencyKey, attempt.source, attempt.destination, attempt.amountStroops,
    attempt.feeStroops, attempt.sequence, attempt.minTime, attempt.maxTime, attempt.transactionHash];
  if (attempt.version >= 2) fields.push(asset.type, asset.code, asset.type === "issued" ? asset.issuer : "");
  if (attempt.version === 6) fields.push(attempt.operationType ?? "");
  if (attempt.version === 4) fields.push(attempt.memo?.type ?? "none", attempt.memo?.value ?? "");
  return fields.join("|");
}

function matchesEnvelope(attempt: StoredTestnetPaymentAttempt): boolean {
  try {
    const asset = attemptAsset(attempt);
    const destination = parseStellarDestination(attempt.destination);
    const memo = parsePaymentMemo(attempt.memo);
    const memoVersionValid = attempt.version === 4 ? memo !== undefined && memo !== null : attempt.memo === undefined;
    const destinationVersionValid = !!destination && (attempt.version === 3
      ? destination.muxedId !== undefined
      : attempt.version === 4 || destination.muxedId === undefined);
    const operationVersionValid = attempt.version === 6
      ? attempt.operationType === "create_account"
      : attempt.operationType === undefined || attempt.operationType === "payment";
    if (!asset || !destination || !memoVersionValid || !destinationVersionValid || !operationVersionValid || !attempt.attemptId || !attempt.intentId || !attempt.idempotencyKey ||
      !HASH.test(attempt.transactionHash) || !INTEGER.test(attempt.amountStroops) ||
      !INTEGER.test(attempt.feeStroops) || BigInt(attempt.feeStroops) < BigInt(100) || BigInt(attempt.feeStroops) > MAX_PREVIEW_FEE_STROOPS ||
      !INTEGER.test(attempt.sequence) || !/^\d+$/.test(attempt.minTime) || !INTEGER.test(attempt.maxTime) ||
      !Number.isFinite(Date.parse(attempt.createdAt)) || typeof attempt.broadcastRequested !== "boolean") return false;
    const tx = TransactionBuilder.fromXDR(attempt.signedXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(tx instanceof Transaction) || tx.source !== attempt.source || tx.sequence !== attempt.sequence ||
      tx.fee !== attempt.feeStroops || !tx.timeBounds || tx.timeBounds.minTime !== attempt.minTime ||
      tx.timeBounds.maxTime !== attempt.maxTime || BigInt(attempt.maxTime) <= BigInt(attempt.minTime) ||
      tx.operations.length !== 1 || tx.signatures.length !== 1 ||
      hashHex(tx.hash()) !== attempt.transactionHash) return false;
    const decodedMemo = tx.memo.type === "none" ? undefined : tx.memo.type === "text" ? parsePaymentMemo({ type: "text", value: typeof tx.memo.value === "string" ? tx.memo.value : tx.memo.value instanceof Uint8Array ? new TextDecoder("utf-8", { fatal: true }).decode(tx.memo.value) : "" }) : tx.memo.type === "id" ? parsePaymentMemo({ type: "id", value: String(tx.memo.value) }) : null;
    if (decodedMemo === null || JSON.stringify(decodedMemo ?? null) !== JSON.stringify(attempt.memo ?? null)) return false;
    const operation = tx.operations[0];
    if (operation.source !== undefined) return false;
    if (attempt.version === 6) {
      if (operation.type !== "createAccount" || !("destination" in operation) || !("startingBalance" in operation) ||
        operation.destination !== attempt.destination) return false;
      const startingBalance = parsePaymentAmount(operation.startingBalance);
      if (!startingBalance.ok || startingBalance.value.minorUnits.toString() !== attempt.amountStroops) return false;
    } else {
      if (operation.type !== "payment" || !("destination" in operation) || !("asset" in operation) || !("amount" in operation) ||
        operation.destination !== attempt.destination ||
        !samePaymentAsset(operation.asset.isNative()
          ? { type: "native", code: "XLM" }
          : { type: "issued", code: operation.asset.getCode(), issuer: operation.asset.getIssuer() ?? "" }, asset)) return false;
      const amount = parsePaymentAmount(operation.amount);
      if (!amount.ok || amount.value.minorUnits.toString() !== attempt.amountStroops) return false;
    }
    if (!Keypair.fromPublicKey(attempt.source).verify(tx.hash(), tx.signatures[0].signature)) return false;
    return attempt.intentFingerprint === fingerprint(attempt, asset);
  } catch {
    return false;
  }
}

/** A corrupt record blocks further work; it is never silently overwritten. */
export function readTestnetPaymentAttempt(storage: Pick<Storage, "getItem">, source: string): AttemptLookup {
  let raw: string | null;
  try {
    raw = storage.getItem(paymentAttemptStorageKey(source));
  } catch {
    return { status: "invalid", message: "Browser storage is unavailable. No payment can be submitted." };
  }
  if (raw === null) return { status: "empty" };
  if (raw.length > 20_000) return { status: "invalid", message: "The stored payment attempt is too large to validate. Do not create another payment until it is investigated." };
  try {
    const attempt = JSON.parse(raw) as StoredTestnetPaymentAttempt;
    if (attempt.source !== source || !matchesEnvelope(attempt)) throw new Error("Invalid record");
    return { status: "stored", attempt };
  } catch {
    return { status: "invalid", message: "A stored payment attempt could not be validated. Do not create another payment until this attempt is investigated." };
  }
}

function writeAttempt(storage: Pick<Storage, "setItem" | "getItem">, attempt: StoredTestnetPaymentAttempt): boolean {
  try {
    const serialized = JSON.stringify(attempt);
    storage.setItem(paymentAttemptStorageKey(attempt.source), serialized);
    return storage.getItem(paymentAttemptStorageKey(attempt.source)) === serialized;
  } catch {
    return false;
  }
}

function persistUnderLock(
  review: ReviewedUnsignedTestnetPayment,
  signedXdr: string,
  storage: Pick<Storage, "getItem" | "setItem">,
  now: () => Date,
): AttemptResult {
  if (!isReviewedUnsignedTestnetPayment(review)) {
    return { ok: false, code: "invalid", message: "An in-session reviewed payment is required." };
  }
  const preview = review.preview;
  try { if (hasOtherTestnetAttempt(storage, preview.source, paymentAttemptStorageKey(preview.source))) return { ok: false, code: "existing_attempt", message: "Resolve the saved claim, batch or path payment before another payment." }; } catch { return { ok: false, code: "storage_unavailable", message: "Browser storage unavailable." }; }
  const existing = readTestnetPaymentAttempt(storage, preview.source);
  if (existing.status === "invalid") return { ok: false, code: "storage_unavailable", message: existing.message };
  if (existing.status === "stored") return { ok: false, code: "existing_attempt", message: "Resolve the stored attempt for this account before signing another payment." };
  try {
    if (preview.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE || BigInt(preview.maxTime) <= BigInt(Math.floor(now().getTime() / 1000))) throw new Error("Expired or wrong network");
    const unsigned = TransactionBuilder.fromXDR(preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
    const signed = TransactionBuilder.fromXDR(signedXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(unsigned instanceof Transaction) || !(signed instanceof Transaction) ||
      hashHex(unsigned.hash()) !== hashHex(signed.hash()) || unsigned.signatures.length !== 0 ||
      signed.signatures.length !== 1) throw new Error("Changed envelope");
    const transactionHash = hashHex(signed.hash());
    if (preview.operationType === "create_account") {
      if (preview.memo !== "none" || preview.asset.type !== "native" || parseStellarDestination(preview.destination)?.muxedId !== undefined ||
        preview.minimumBalanceStroops === undefined || BigInt(preview.amountStroops) < BigInt(preview.minimumBalanceStroops)) {
        throw new Error("Invalid account-creation preview");
      }
    }
    const attempt: StoredTestnetPaymentAttempt = {
      version: preview.operationType === "create_account" ? 6
        : preview.memo !== "none" ? 4
        : parseStellarDestination(preview.destination)?.muxedId === undefined ? 2 : 3,
      operationType: preview.operationType,
      asset: preview.asset,
      ...(preview.memo === "none" ? {} : { memo: preview.memo }),
      attemptId: crypto.randomUUID(),
      intentId: preview.intentId,
      idempotencyKey: preview.idempotencyKey,
      intentFingerprint: "",
      source: preview.source,
      destination: preview.destination,
      amountStroops: preview.amountStroops,
      feeStroops: preview.feeStroops,
      sequence: preview.sequence,
      minTime: preview.minTime,
      maxTime: preview.maxTime,
      transactionHash,
      signedXdr,
      createdAt: now().toISOString(),
      broadcastRequested: false,
    };
    attempt.intentFingerprint = fingerprint(attempt, preview.asset);
    if (!matchesEnvelope(attempt) || signed.fee !== preview.feeStroops ||
      signed.timeBounds?.minTime !== preview.minTime) throw new Error("Signed fields did not match review");
    if (!writeAttempt(storage, attempt)) {
      return { ok: false, code: "storage_unavailable", message: "The signed payment could not be saved. Nothing was submitted." };
    }
    return { ok: true, attempt };
  } catch {
    return { ok: false, code: "invalid", message: "The signed envelope did not match the reviewed Testnet payment. Nothing was submitted." };
  }
}

export interface PersistAttemptOptions {
  storage: Pick<Storage, "getItem" | "setItem">;
  now?: () => Date;
  withLock?: (name: string, work: () => Promise<AttemptResult>) => Promise<AttemptResult>;
}

/** Save before broadcast; Web Locks prevent another Feyo tab overwriting it. */
export async function persistSignedTestnetPaymentAttempt(
  review: ReviewedUnsignedTestnetPayment,
  signedXdr: string,
  options: PersistAttemptOptions,
): Promise<AttemptResult> {
  if (!isReviewedUnsignedTestnetPayment(review)) {
    return { ok: false, code: "invalid", message: "An in-session reviewed payment is required." };
  }
  const lockName = `feyo:testnet:submit:${review.preview.source}`;
  const work = async () => persistUnderLock(review, signedXdr, options.storage, options.now ?? (() => new Date()));
  if (options.withLock) return options.withLock(lockName, work);
  if (typeof navigator === "undefined" || !navigator.locks?.request) {
    return { ok: false, code: "storage_unavailable", message: "This browser cannot coordinate payment attempts across tabs. Nothing was submitted." };
  }
  try {
    return await navigator.locks.request(lockName, { mode: "exclusive" }, work);
  } catch {
    return { ok: false, code: "storage_unavailable", message: "Could not reserve the payment attempt across tabs. Nothing was submitted." };
  }
}

function expected(attempt: StoredTestnetPaymentAttempt) {
  const asset = attemptAsset(attempt);
  if (!asset) throw new Error("Invalid stored asset");
  return {
    network: "testnet" as const,
    transactionHash: attempt.transactionHash,
    source: attempt.source,
    destination: attempt.destination,
    amountStroops: BigInt(attempt.amountStroops),
    asset,
    ...(attempt.operationType ? { operationType: attempt.operationType } : {}),
    memo: attempt.memo ?? null,
  };
}

const resolvedAttemptOutcomes = new WeakMap<object, string>();
function outcomeAttemptIdentity(attempt: StoredTestnetPaymentAttempt): string {
  return JSON.stringify([attempt.attemptId, attempt.intentFingerprint, attempt.transactionHash, attempt.signedXdr]);
}
function rememberResolvedOutcome(attempt: StoredTestnetPaymentAttempt, outcome: AttemptOutcome): AttemptOutcome {
  if (outcome.status === "verified" || outcome.status === "failed" || outcome.status === "expired") {
    resolvedAttemptOutcomes.set(outcome, outcomeAttemptIdentity(attempt));
  }
  return outcome;
}
/** Only an in-process ledger result for the same validated envelope authorizes archival and clearing. */
export function isResolvedTestnetPaymentAttemptOutcome(attempt: StoredTestnetPaymentAttempt, outcome: unknown): outcome is AttemptOutcome {
  return typeof outcome === "object" && outcome !== null && resolvedAttemptOutcomes.get(outcome) === outcomeAttemptIdentity(attempt);
}

function fromVerification(attempt: StoredTestnetPaymentAttempt, verification: TestnetPaymentVerificationResult): AttemptOutcome | null {
  if (verification.status === "verified") return rememberResolvedOutcome(attempt, { status: "verified", transactionHash: attempt.transactionHash, verification });
  if (verification.status === "failed" || verification.status === "mismatched") return rememberResolvedOutcome(attempt, { status: verification.status, transactionHash: attempt.transactionHash, verification });
  return null;
}

export interface ReconcileAttemptOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
  storage?: Pick<Storage, "getItem">;
}

export async function latestTestnetLedgerAfter(
  maxTime: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<number | null> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = fetchImpl(`${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`, {
      method: "GET", headers: { Accept: "application/json" }, signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) return null;
      const body: unknown = await response.json();
      if (typeof body !== "object" || body === null || !("_embedded" in body) ||
        typeof body._embedded !== "object" || body._embedded === null ||
        !("records" in body._embedded) || !Array.isArray(body._embedded.records) ||
        body._embedded.records.length !== 1) return null;
      const ledger: unknown = body._embedded.records[0];
      if (typeof ledger !== "object" || ledger === null || !("sequence" in ledger) ||
        !("closed_at" in ledger) || !Number.isSafeInteger(ledger.sequence) ||
        Number(ledger.sequence) <= 0 || typeof ledger.closed_at !== "string") return null;
      const closedAt = Date.parse(ledger.closed_at);
      if (!Number.isFinite(closedAt) || closedAt <= Number(maxTime) * 1000) return null;
      return Number(ledger.sequence);
    }).catch(() => null);
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => { abort(); resolve(null); }, 5_000);
    });
    return await Promise.race([work, deadline]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export async function destinationAllowsNoMemo(
  destination: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
  memo?: PaymentMemo,
): Promise<boolean> {
  const parsedDestination = parseStellarDestination(destination);
  if (!parsedDestination) return false;
  const accountAddress = parsedDestination.baseAddress;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = fetchImpl(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${encodeURIComponent(accountAddress)}`, {
      method: "GET", headers: { Accept: "application/json" }, signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) return false;
      const body: unknown = await response.json();
      if (!isRecord(body) || body.account_id !== accountAddress) return false;
      if (body.data !== undefined && !isRecord(body.data)) return false;
      const memoRequired = isRecord(body.data) ? body.data["config.memo_required"] : undefined;
      if (memoRequired !== undefined && typeof memoRequired !== "string") return false;
      return memoRequired !== "MQ==" || memo !== undefined;
    }).catch(() => false);
    const deadline = new Promise<false>((resolve) => {
      timer = setTimeout(() => { abort(); resolve(false); }, 5_000);
    });
    return await Promise.race([work, deadline]);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** Missing (false), present (true), or unknown (null) destination account. */
export async function testnetAccountExists(
  destination: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<boolean | null> {
  const parsed = parseStellarDestination(destination);
  if (!parsed || parsed.muxedId !== undefined) return null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = fetchImpl(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${encodeURIComponent(parsed.baseAddress)}`, {
      method: "GET", headers: { Accept: "application/json" }, signal: controller.signal,
    }).then(async (response) => {
      if (response.status === 404) return false;
      if (!response.ok) return null;
      const body: unknown = await response.json();
      return isRecord(body) && body.account_id === parsed.baseAddress ? true : null;
    }).catch(() => null);
    const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => { abort(); resolve(null); }, 5_000); });
    return await Promise.race([work, deadline]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** Exact-hash ledger lookup; a 404 or provider error remains uncertain. */
export async function reconcileTestnetPaymentAttempt(
  attempt: StoredTestnetPaymentAttempt,
  options: ReconcileAttemptOptions = {},
): Promise<AttemptOutcome> {
  if (!matchesEnvelope(attempt)) return { status: "blocked", message: "Stored attempt validation failed." };
  if (options.storage && isSavedAttemptFromBeforeReset(options.storage, attempt.createdAt)) {
    return {
      status: "blocked",
      message: "This saved attempt is from before the reset and cannot settle on the new Testnet. Review saved data from /app/privacy.",
    };
  }
  const client = createTestnetHorizonVerificationClient({ fetchImpl: options.fetchImpl });
  const verification = await verifyTestnetPaymentWithTimeout(expected(attempt), { client, signal: options.signal });
  if (verification.status === "not_found" &&
    Math.floor((options.now ?? (() => new Date()))().getTime() / 1000) > Number(attempt.maxTime)) {
    const ledger = await latestTestnetLedgerAfter(attempt.maxTime, options.fetchImpl ?? globalThis.fetch, options.signal);
    if (ledger !== null) {
      const finalCheck = await verifyTestnetPaymentWithTimeout(expected(attempt), { client, signal: options.signal });
      const found = fromVerification(attempt, finalCheck);
      if (found) return found;
      if (finalCheck.status === "not_found") {
        return rememberResolvedOutcome(attempt, { status: "expired", transactionHash: attempt.transactionHash, ledger, message: "A Testnet ledger closed after this envelope expired, and the exact hash is still absent. This signed attempt can no longer settle." });
      }
    }
  }
  return fromVerification(attempt, verification) ?? {
    status: "pending",
    transactionHash: attempt.transactionHash,
    lookup: verification.status === "not_found" ? "not_found" : "unavailable",
    message: verification.status === "not_found"
      ? "No ledger record yet. This payment may still settle; check this exact hash again."
      : "Could not establish the ledger result. Keep this attempt and check its exact hash again.",
    ...(verification.status === "unavailable" && verification.httpStatus !== undefined
      ? { httpStatus: verification.httpStatus }
      : {}),
  };
}

export interface SubmitAttemptOptions extends ReconcileAttemptOptions {
  /** Re-read the extension, including the exact Testnet passphrase, before broadcasting. */
  confirmWallet: () => Promise<boolean>;
  storage: Pick<Storage, "getItem" | "setItem">;
  submissionTimeoutMs?: number;
  /** Test seam. Browser submissions use Web Locks across tabs. */
  withLock?: (name: string, work: () => Promise<AttemptOutcome>) => Promise<AttemptOutcome>;
}

async function submitUnderLock(
  attempt: StoredTestnetPaymentAttempt,
  options: SubmitAttemptOptions,
): Promise<AttemptOutcome> {
  const timeoutMs = options.submissionTimeoutMs ?? SUBMISSION_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    return { status: "blocked", message: "Submission timeout was invalid. Nothing was submitted." };
  }
  try { if (hasOtherTestnetAttempt(options.storage, attempt.source, paymentAttemptStorageKey(attempt.source))) return { status: "blocked", message: "Resolve the saved claim, batch or path payment first." }; } catch { return { status: "blocked", message: "Browser storage unavailable." }; }
  const stored = readTestnetPaymentAttempt(options.storage, attempt.source);
  if (stored.status !== "stored" || stored.attempt.attemptId !== attempt.attemptId ||
    stored.attempt.transactionHash !== attempt.transactionHash || stored.attempt.signedXdr !== attempt.signedXdr) {
    return { status: "blocked", message: "The saved attempt changed or is unavailable. Nothing was submitted." };
  }
  if (isSavedAttemptFromBeforeReset(options.storage, stored.attempt.createdAt)) {
    return {
      status: "blocked",
      message: "This saved attempt is from before the reset and cannot be submitted on the new Testnet. Review your saved data on /app/privacy.",
    };
  }
  if (!(await options.confirmWallet())) return { status: "blocked", message: "The active wallet account or network changed. Nothing was submitted." };
  if (options.signal?.aborted) return { status: "blocked", message: "Submission was cancelled before a network request." };
  const existing = await reconcileTestnetPaymentAttempt(attempt, options);
  if (existing.status !== "pending") return existing;
  if (existing.lookup !== "not_found") return existing;
  const sequence = await readTestnetSourceSequence(attempt.source, { fetchImpl: options.fetchImpl, signal: options.signal });
  if (!sequence.ok && sequence.code === "signer_limit") return { status: "blocked", message: signerLimit };
  if (!sequence.ok || BigInt(sequence.sequence) + BigInt(1) !== BigInt(attempt.sequence)) {
    return { status: "blocked", message: "The source sequence is unavailable or changed. Check the original hash; no new envelope was sent." };
  }
  if (attempt.operationType === "create_account") {
    const exists = await testnetAccountExists(attempt.destination, options.fetchImpl ?? globalThis.fetch, options.signal);
    if (exists !== false) {
      return { status: "blocked", message: "The destination now exists or could not be checked. No POST was sent. Build a fresh payment preview instead of creating this account." };
    }
  } else if (!(await destinationAllowsNoMemo(attempt.destination, options.fetchImpl ?? globalThis.fetch, options.signal, attempt.memo))) {
    return { status: "blocked", message: "The destination memo requirement could not be satisfied or checked. Nothing was submitted." };
  }
  const asset = attemptAsset(attempt);
  if (!asset) return { status: "blocked", message: "The saved asset identity is invalid. Nothing was submitted." };
  if (asset.type === "issued") {
    const readiness = await recheckIssuedAssetPaymentAccounts(
      attempt.source, parseStellarDestination(attempt.destination)?.baseAddress ?? attempt.destination, asset, attempt.amountStroops, attempt.feeStroops,
      options.fetchImpl ?? globalThis.fetch, options.signal,
    );
    if (!readiness.ok) return { status: "blocked", message: `${readiness.message} Nothing was submitted.` };
  } else {
    const freshBalances = await fetchTestnetAccountBalances(attempt.source, {
      fetchImpl: options.fetchImpl,
      signal: options.signal,
      timeoutMs: 5_000,
    });
    if (!freshBalances.ok) return { status: "blocked", message: `Could not verify current spendable XLM before broadcast (${freshBalances.error.message}). Nothing was submitted.` };
    const native = freshBalances.value.balances.find((balance) => balance.kind === "native");
    if (!native?.spendableStroops) return { status: "blocked", message: "Current reserve and offer-liability data is unavailable. Nothing was submitted." };
    const required = BigInt(attempt.amountStroops) + BigInt(attempt.feeStroops);
    const spendable = BigInt(native.spendableStroops);
    if (required > spendable) {
      return { status: "blocked", message: `Only ${formatStroopsAsXlm(spendable)} XLM is spendable after reserve and offer liabilities; this payment needs ${formatStroopsAsXlm(required)} XLM including its fee. Nothing was submitted.` };
    }
  }
  if (!(await options.confirmWallet())) return { status: "blocked", message: "The active wallet account or network changed before broadcast." };
  const reloaded = readTestnetPaymentAttempt(options.storage, attempt.source);
  if (reloaded.status !== "stored" || reloaded.attempt.attemptId !== attempt.attemptId ||
    reloaded.attempt.signedXdr !== attempt.signedXdr) {
    return { status: "blocked", message: "The saved attempt changed before broadcast." };
  }
  if (options.signal?.aborted) return { status: "blocked", message: "Submission was cancelled before broadcast." };
  if (BigInt(attempt.maxTime) <= BigInt(Math.floor((options.now ?? (() => new Date()))().getTime() / 1000))) {
    return { status: "pending", transactionHash: attempt.transactionHash, lookup: "not_found", message: "The envelope expired with no confirmed result. Do not create another payment until the exact hash is reconciled." };
  }
  const marked = { ...reloaded.attempt, broadcastRequested: true };
  if (!writeAttempt(options.storage, marked)) return { status: "blocked", message: "Could not record the broadcast request. Nothing was submitted." };

  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  type PostResult = { ok: boolean; rejectionReason?: string; httpStatus?: number };
  let postResult: PostResult = { ok: false };
  try {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    const posting = fetchImpl(`${STELLAR_TESTNET_HORIZON_URL}/transactions`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ tx: marked.signedXdr }),
      signal: controller.signal,
    }).then(async (response): Promise<PostResult> => {
      if (!response.ok) {
        // Only a well-formed 400 error body can carry a rejection code. A
        // timeout, 504 or malformed body gives no diagnostic reason.
        if (response.status !== 400) return { ok: false, httpStatus: response.status };
        try {
          const body: unknown = await limitedJson(response, controller.signal, 32_000);
          return { ok: false, httpStatus: response.status, rejectionReason: describeHorizonResultCodes(body) };
        } catch {
          return { ok: false, httpStatus: response.status };
        }
      }
      const body: unknown = await response.json();
      return { ok: typeof body === "object" && body !== null && "hash" in body && body.hash === attempt.transactionHash };
    }).catch((): PostResult => ({ ok: false }));
    const deadline = new Promise<PostResult>((resolve) => {
      timer = setTimeout(() => { abort(); resolve({ ok: false }); }, timeoutMs);
    });
    postResult = await Promise.race([posting, deadline]);
    if (!postResult.ok) {
      if (!controller.signal.aborted) abort();
      if (options.signal?.aborted) {
        return {
          status: "pending", transactionHash: attempt.transactionHash, lookup: "unavailable",
          message: "The submission result is unknown. Check the exact hash before any retry.",
          ...(postResult.rejectionReason ? { rejectionReason: postResult.rejectionReason } : {}),
        };
      }
    }
  } catch {
    // A timeout, aborted request, dropped connection, or malformed response may
    // occur after Horizon accepted the envelope. The exact hash is authoritative.
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
  const outcome = await reconcileTestnetPaymentAttempt(attempt, { fetchImpl: options.fetchImpl });
  if (outcome.status === "pending" && (postResult.rejectionReason || postResult.httpStatus !== undefined)) {
    return {
      ...outcome,
      ...(postResult.rejectionReason ? { rejectionReason: postResult.rejectionReason } : {}),
      ...(postResult.httpStatus !== undefined ? { httpStatus: postResult.httpStatus } : {}),
    };
  }
  return outcome;
}

/** One deliberate POST of the persisted envelope. No automatic retry or new sequence. */
export async function submitPersistedTestnetPaymentAttempt(
  attempt: StoredTestnetPaymentAttempt,
  options: SubmitAttemptOptions,
): Promise<AttemptOutcome> {
  const lockName = `feyo:testnet:submit:${attempt.source}`;
  if (options.withLock) return options.withLock(lockName, () => submitUnderLock(attempt, options));
  if (typeof navigator === "undefined" || !navigator.locks?.request) {
    return { status: "blocked", message: "This browser cannot coordinate payment attempts across tabs. Nothing was submitted." };
  }
  try {
    return await navigator.locks.request(lockName, { mode: "exclusive" }, () => submitUnderLock(attempt, options));
  } catch {
    return { status: "blocked", message: "Could not reserve this payment attempt across tabs. Nothing was submitted." };
  }
}
