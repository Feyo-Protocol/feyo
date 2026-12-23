import { isSavedAttemptFromBeforeReset } from "./testnet-reset";
import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { limitedJson, withDeadline } from "../async/bounded";
import { isValidStellarPublicKey } from "./address";
import { hasOtherTestnetAttempt, trustlineAttemptStorageKey } from "./attempt-keys";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "./network";
import { readTestnetSourceSequence } from "./source-sequence";
import { paymentSignerError } from "./signers";
import type { ReadObservation } from "./read-provider";
import type { WalletProvider, WalletState } from "../../wallet/types";

/**
 * A separate, explicitly reviewed Testnet changeTrust lifecycle.
 *
 * This module builds and decodes one unsigned transaction, requires a
 * dedicated wallet signer, persists the signed envelope before broadcast,
 * submits only on a separate click, and accepts ledger evidence only after an
 * exact-hash lookup plus a fresh account read. It never calls an asset safe or
 * official, never touches payment signing, and never resubmits on timeout.
 */

const TIMEOUT_MS = 10_000;
const DEFAULT_VALIDITY_SECONDS = 300;
const MIN_VALIDITY_SECONDS = 60;
const MAX_VALIDITY_SECONDS = 900;
const MIN_FEE = BigInt(100);
export const MAX_TRUSTLINE_FEE_STROOPS = BigInt(100_000);
const CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;
const INTEGER = /^[1-9]\d*$/;
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/;
const SEQUENCE = /^(?:0|[1-9]\d{0,18})$/;

export type TrustlineAction = "add" | "remove";

export interface TrustlineRequest {
  action: TrustlineAction;
  code: string;
  issuer: string;
  /** Native XLM `limit` for a credit trustline; optional when adding. */
  limit?: string;
  intentId: string;
  idempotencyKey: string;
}

export interface DecodedTrustline {
  network: "testnet";
  networkPassphrase: string;
  action: TrustlineAction;
  source: string;
  code: string;
  issuer: string;
  /** Exact integer trustline limit in stroops, as a decimal string. */
  limitStroops: string;
  feeStroops: string;
  sequence: string;
  minTime: string;
  maxTime: string;
  operationCount: 1;
  signatureCount: 0;
  memo: "none";
}

export interface TrustlinePreview extends DecodedTrustline {
  intentId: string;
  idempotencyKey: string;
  unsignedXdr: string;
  sourceAccountSequence: string;
  sourceNativeBalance: string;
  baseReserveStroops: string;
  minimumBalanceStroops?: string;
  observedAt: string;
  observations: { source: ReadObservation; fee: ReadObservation; ledger: ReadObservation };
  signed: false;
  submitted: false;
}

export type TrustlineErrorCode =
  | "invalid_request" | "unsupported_network" | "invalid_source" | "asset_not_ready"
  | "trustline_exists" | "trustline_missing" | "trustline_not_empty"
  | "fee_unavailable" | "fee_too_high" | "reserve_unavailable" | "insufficient_xlm"
  | "malformed_response" | "unavailable" | "build_failed" | "cancelled";

export interface TrustlineError { code: TrustlineErrorCode; message: string }
export type BuildTrustlineResult = { ok: true; preview: TrustlinePreview } | { ok: false; error: TrustlineError };

export interface TrustlineOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
  timeoutMs?: number;
  validitySeconds?: number;
}

function fail(code: TrustlineErrorCode, message: string): TrustlineError { return { code, message }; }
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function decimalToStroops(value: string): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * BigInt(10_000_000) + BigInt(fraction.padEnd(7, "0"));
}
function stroopsToXlm(stroops: bigint): string {
  const value = stroops.toString().padStart(8, "0");
  const whole = value.slice(0, -7).replace(/^0+(?=\d)/, "");
  const fraction = value.slice(-7).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

async function readJson(path: string, options: TrustlineOptions): Promise<{ ok: true; status: number; body: unknown; observation: ReadObservation } | { ok: false; error: TrustlineError }> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  if (typeof fetchImpl !== "function") return { ok: false, error: fail("unavailable", "No fetch implementation is available for Testnet Horizon.") };
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) return { ok: false, error: fail("invalid_request", "Read deadline was invalid.") };
  try {
    const read = await withDeadline(async (signal) => {
      const response = await fetchImpl(`${STELLAR_TESTNET_HORIZON_URL}${path}`, { method: "GET", headers: { Accept: "application/json" }, redirect: "error", credentials: "omit", signal });
      let body: unknown = null;
      if (response.ok) {
        try { body = await limitedJson(response, signal); } catch { return { status: response.status, malformed: true, observation: { provider: "Horizon" as const } }; }
      }
      const ledger = Number(response.headers?.get("latest-ledger"));
      return { status: response.status, body, malformed: false, observation: { provider: "Horizon" as const, ledger: Number.isSafeInteger(ledger) && ledger > 0 ? ledger : undefined } };
    }, { signal: options.signal, timeoutMs });
    if (read.malformed) return { ok: false, error: fail("malformed_response", "Testnet Horizon returned a response that was not valid JSON.") };
    return { ok: true, status: read.status, body: read.body, observation: read.observation };
  } catch {
    if (options.signal?.aborted) return { ok: false, error: fail("cancelled", "Trustline preview was cancelled.") };
    return { ok: false, error: fail("unavailable", "Could not reach Stellar Testnet Horizon.") };
  }
}

interface SourceContext { sequence: string; nativeBalance: string; reserveEntries: number; sellingLiabilities: bigint }
function parseSource(body: unknown, source: string): SourceContext | TrustlineError {
  if (!isRecord(body) || body.account_id !== source || typeof body.sequence !== "string" || !SEQUENCE.test(body.sequence) || BigInt(body.sequence) >= BigInt("9223372036854775807") || !Array.isArray(body.balances)) {
    return fail("malformed_response", "The source account response could not be used.");
  }
  if (paymentSignerError(body, source)) return fail("invalid_source", "The source requires an unsupported signer policy. No trustline was authorized.");
  for (const key of ["subentry_count", "num_sponsoring", "num_sponsored"] as const) {
    if (!Number.isSafeInteger(body[key]) || (body[key] as number) < 0 || (body[key] as number) > 4294967295) return fail("malformed_response", "Account reserve counters were missing or malformed.");
  }
  const reserveEntries = 2 + (body.subentry_count as number) + (body.num_sponsoring as number) - (body.num_sponsored as number);
  if (reserveEntries < 0) return fail("malformed_response", "Account reserve counters were inconsistent.");
  const native = body.balances.filter((line) => isRecord(line) && line.asset_type === "native");
  const line = native[0];
  if (native.length !== 1 || !isRecord(line) || typeof line.balance !== "string" || !DECIMAL.test(line.balance) ||
    typeof line.selling_liabilities !== "string" || !DECIMAL.test(line.selling_liabilities)) {
    return fail("malformed_response", "The source native balance or selling liabilities were missing or malformed.");
  }
  return { sequence: body.sequence, nativeBalance: line.balance, reserveEntries, sellingLiabilities: decimalToStroops(line.selling_liabilities) };
}

function trustlineState(body: unknown, code: string, issuer: string): { present: boolean; balance: string; liabilities: string; limit?: string } | TrustlineError {
  if (!isRecord(body) || !Array.isArray(body.balances)) return fail("malformed_response", "The source balance list was missing.");
  const matches = body.balances.filter((line) => isRecord(line) &&
    (line.asset_type === "credit_alphanum4" || line.asset_type === "credit_alphanum12") &&
    line.asset_code === code && line.asset_issuer === issuer);
  if (matches.length === 0) return { present: false, balance: "0", liabilities: "0" };
  const line = matches[0];
  if (matches.length !== 1 || !isRecord(line) || typeof line.balance !== "string" || !DECIMAL.test(line.balance) ||
    typeof line.limit !== "string" || !DECIMAL.test(line.limit) ||
    typeof line.buying_liabilities !== "string" || !DECIMAL.test(line.buying_liabilities) ||
    typeof line.selling_liabilities !== "string" || !DECIMAL.test(line.selling_liabilities)) {
    return fail("malformed_response", "The exact trustline balance, limit or liabilities were missing or malformed.");
  }
  return { present: true, balance: line.balance, limit: line.limit,
    liabilities: (decimalToStroops(line.buying_liabilities) + decimalToStroops(line.selling_liabilities)).toString() };
}

function parseFee(body: unknown): bigint | TrustlineError {
  if (!isRecord(body) || !isRecord(body.fee_charged) || typeof body.last_ledger_base_fee !== "string" || typeof body.fee_charged.p70 !== "string" ||
    !INTEGER.test(body.last_ledger_base_fee) || !INTEGER.test(body.fee_charged.p70)) return fail("fee_unavailable", "Horizon fee statistics were missing or malformed.");
  let fee = BigInt(body.fee_charged.p70);
  if (fee < BigInt(body.last_ledger_base_fee)) fee = BigInt(body.last_ledger_base_fee);
  if (fee < MIN_FEE) fee = MIN_FEE;
  if (fee > MAX_TRUSTLINE_FEE_STROOPS) return fail("fee_too_high", `Recent Testnet fees (${fee} stroops) exceed Feyo's ${MAX_TRUSTLINE_FEE_STROOPS} stroop ceiling.`);
  return fee;
}

function parseLedger(body: unknown): { reserve: bigint; ledger: number } | TrustlineError {
  if (!isRecord(body) || !isRecord(body._embedded) || !Array.isArray(body._embedded.records) || body._embedded.records.length !== 1) return fail("reserve_unavailable", "Horizon did not return exactly one latest ledger.");
  const ledger = body._embedded.records[0];
  if (!isRecord(ledger) || !Number.isSafeInteger(ledger.sequence) || (ledger.sequence as number) <= 0 ||
    typeof ledger.base_reserve_in_stroops !== "number" || !Number.isSafeInteger(ledger.base_reserve_in_stroops) || ledger.base_reserve_in_stroops < 100 || ledger.base_reserve_in_stroops > 4294967295) return fail("reserve_unavailable", "The latest ledger did not report a valid base reserve.");
  return { reserve: BigInt(ledger.base_reserve_in_stroops), ledger: ledger.sequence as number };
}

/** Decodes unsigned XDR and compares every field with the requested trustline. */
export function decodeUnsignedTrustlineXdr(unsignedXdr: unknown, expected: { source: string; code: string; issuer: string; limitStroops: string }, options: { allowSigned?: boolean } = {}): { ok: true; value: DecodedTrustline } | { ok: false; error: TrustlineError } {
  if (typeof unsignedXdr !== "string" || !unsignedXdr) return { ok: false, error: fail("build_failed", "Unsigned XDR must be a non-empty base64 string.") };
  let tx: Transaction;
  try {
    const decoded = TransactionBuilder.fromXDR(unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(decoded instanceof Transaction)) return { ok: false, error: fail("build_failed", "Fee-bump transactions are not supported.") };
    tx = decoded;
  } catch (error) {
    return { ok: false, error: fail("build_failed", `XDR could not be decoded as a Testnet transaction: ${error instanceof Error ? error.message : String(error)}`) };
  }
  if ((!options.allowSigned && tx.signatures.length !== 0) || (options.allowSigned && tx.signatures.length !== 1) ||
    tx.memo.type !== "none" || tx.source !== expected.source || !isValidStellarPublicKey(tx.source) || tx.operations.length !== 1 ||
    !tx.timeBounds || !/^\d+$/.test(tx.timeBounds.minTime) || !INTEGER.test(tx.timeBounds.maxTime) || BigInt(tx.timeBounds.maxTime) <= BigInt(tx.timeBounds.minTime) ||
    !INTEGER.test(tx.fee) || !SEQUENCE.test(tx.sequence)) {
    return { ok: false, error: fail("build_failed", "The unsigned trustline transaction had unexpected fields.") };
  }
  const op = tx.operations[0];
  if (op.type !== "changeTrust" || !("line" in op) || !("limit" in op) || op.source !== undefined ||
    !(op.line instanceof Asset) || op.line.isNative() || op.line.getCode() !== expected.code || op.line.getIssuer() !== expected.issuer ||
    !DECIMAL.test(op.limit) || decimalToStroops(op.limit).toString() !== expected.limitStroops) {
    return { ok: false, error: fail("build_failed", "The unsigned operation was not the reviewed changeTrust for this exact asset and limit.") };
  }
  const decodedLimitStroops = decimalToStroops(op.limit).toString();
  return {
    ok: true,
    value: {
      network: "testnet", networkPassphrase: tx.networkPassphrase,
      action: BigInt(decodedLimitStroops) === BigInt(0) ? "remove" : "add",
      source: tx.source, code: op.line.getCode(), issuer: op.line.getIssuer() ?? "",
      limitStroops: decodedLimitStroops, feeStroops: tx.fee, sequence: tx.sequence,
      minTime: tx.timeBounds.minTime, maxTime: tx.timeBounds.maxTime,
      operationCount: 1, signatureCount: 0, memo: "none",
    },
  };
}

export async function buildUnsignedTrustlinePreview(
  sourceInput: unknown,
  request: TrustlineRequest,
  options: TrustlineOptions = {}
): Promise<BuildTrustlineResult> {
  const source = typeof sourceInput === "string" ? sourceInput.trim() : "";
  if (!isValidStellarPublicKey(source)) return { ok: false, error: fail("invalid_source", "Connect a Testnet wallet with a valid G... address.") };
  if (!isRecord(request) || (request.action !== "add" && request.action !== "remove") ||
    typeof request.code !== "string" || !CODE_PATTERN.test(request.code) ||
    !isValidStellarPublicKey(request.issuer) || request.code === "XLM" ||
    typeof request.intentId !== "string" || !request.intentId || typeof request.idempotencyKey !== "string" || !request.idempotencyKey) {
    return { ok: false, error: fail("invalid_request", "Choose add or remove, a 1-12 character asset code and a valid G... issuer.") };
  }
  const requestedLimit = request.limit ?? (request.action === "remove" ? "0" : undefined);
  if (requestedLimit !== undefined && !DECIMAL.test(requestedLimit)) return { ok: false, error: fail("invalid_request", "The trustline limit must be an exact decimal amount.") };
  const limitStroops = requestedLimit === undefined ? "9223372036854775807" : decimalToStroops(requestedLimit).toString();
  if ((request.action === "remove") !== (limitStroops === "0")) return { ok: false, error: fail("invalid_request", "Removing a trustline requires a zero limit; adding requires a positive limit.") };
  if (options.signal?.aborted) return { ok: false, error: fail("cancelled", "Trustline preview was cancelled.") };
  const validity = options.validitySeconds ?? DEFAULT_VALIDITY_SECONDS;
  if (!Number.isSafeInteger(validity) || validity < MIN_VALIDITY_SECONDS || validity > MAX_VALIDITY_SECONDS) return { ok: false, error: fail("invalid_request", "Validity must be between 60 and 900 seconds.") };

  const [accountRead, feeRead, ledgerRead] = await Promise.all([
    readJson(`/accounts/${encodeURIComponent(source)}`, options),
    readJson("/fee_stats", options),
    readJson("/ledgers?order=desc&limit=1", options),
  ]);
  if (!accountRead.ok) return { ok: false, error: accountRead.error };
  if (!feeRead.ok) return { ok: false, error: feeRead.error };
  if (!ledgerRead.ok) return { ok: false, error: ledgerRead.error };
  if (accountRead.status === 404) return { ok: false, error: fail("invalid_source", "The connected source account does not exist on Testnet.") };
  if (accountRead.status !== 200 || feeRead.status !== 200 || ledgerRead.status !== 200) return { ok: false, error: fail("unavailable", "Testnet Horizon could not provide account, fee and ledger data.") };
  const sourceContext = parseSource(accountRead.body, source);
  if ("code" in sourceContext) return { ok: false, error: sourceContext };
  const state = trustlineState(accountRead.body, request.code, request.issuer);
  if ("code" in state) return { ok: false, error: state };
  if (request.action === "add" && state.present) return { ok: false, error: fail("trustline_exists", "An exact trustline for this code and issuer already exists. Choose remove to change it.") };
  if (request.action === "remove" && !state.present) return { ok: false, error: fail("trustline_missing", "No exact trustline for this code and issuer was found.") };
  if (request.action === "remove" && (decimalToStroops(state.balance) > BigInt(0) || BigInt(state.liabilities) > BigInt(0))) {
    return { ok: false, error: fail("trustline_not_empty", "This trustline still holds a balance or liabilities. It cannot be removed.") };
  }
  const fee = parseFee(feeRead.body);
  if (typeof fee === "object") return { ok: false, error: fee };
  const ledger = parseLedger(ledgerRead.body);
  if ("code" in ledger) return { ok: false, error: ledger };
  const addedReserve = request.action === "add" ? ledger.reserve : BigInt(0);
  const minimumBalanceStroops = (BigInt(sourceContext.reserveEntries) * ledger.reserve + addedReserve + fee + sourceContext.sellingLiabilities).toString();
  if (decimalToStroops(sourceContext.nativeBalance) < BigInt(minimumBalanceStroops)) {
    return { ok: false, error: fail("insufficient_xlm", `The wallet needs at least ${stroopsToXlm(BigInt(minimumBalanceStroops))} XLM for reserves and the fee before this ${request.action === "add" ? "new trustline" : "trustline removal"}.`) };
  }
  if (options.signal?.aborted) return { ok: false, error: fail("cancelled", "Trustline preview was cancelled.") };
  const observedAt = (options.now ?? (() => new Date()))();
  const minTime = Math.floor(observedAt.getTime() / 1000);
  const maxTime = minTime + validity;
  let unsignedXdr: string;
  try {
    unsignedXdr = new TransactionBuilder(new Account(source, sourceContext.sequence), {
      fee: fee.toString(), networkPassphrase: STELLAR_TESTNET_PASSPHRASE, timebounds: { minTime, maxTime },
    }).addOperation(Operation.changeTrust({ asset: new Asset(request.code, request.issuer), limit: requestedLimit })).build().toXDR();
  } catch (error) {
    return { ok: false, error: fail("build_failed", `The unsigned changeTrust transaction could not be built: ${error instanceof Error ? error.message : String(error)}`) };
  }
  const decoded = decodeUnsignedTrustlineXdr(unsignedXdr, { source, code: request.code, issuer: request.issuer, limitStroops });
  if (!decoded.ok) return { ok: false, error: decoded.error };
  if (decoded.value.action !== request.action || decoded.value.feeStroops !== fee.toString() ||
    BigInt(decoded.value.sequence) !== BigInt(sourceContext.sequence) + BigInt(1) ||
    decoded.value.minTime !== String(minTime) || decoded.value.maxTime !== String(maxTime)) {
    return { ok: false, error: fail("build_failed", "The decoded unsigned XDR did not match the reviewed trustline request.") };
  }
  return {
    ok: true,
    preview: Object.freeze({
      ...decoded.value,
      intentId: request.intentId, idempotencyKey: request.idempotencyKey, unsignedXdr,
      sourceAccountSequence: sourceContext.sequence, sourceNativeBalance: sourceContext.nativeBalance,
      baseReserveStroops: ledger.reserve.toString(),
      ...(request.action === "add" ? { minimumBalanceStroops } : {}),
      observedAt: observedAt.toISOString(),
      observations: { source: accountRead.observation, fee: feeRead.observation, ledger: { provider: "Horizon" as const, ledger: ledger.ledger } },
      signed: false as const, submitted: false as const,
    }),
  };
}

const trustedReviews = new WeakMap<object, string>();
export interface ReviewedTrustline { preview: TrustlinePreview; reviewedAt: string }
function reviewFingerprint(review: ReviewedTrustline): string { return JSON.stringify({ preview: review.preview, reviewedAt: review.reviewedAt }); }

export function confirmTrustlineReview(preview: TrustlinePreview, input: { acknowledged: boolean; now?: () => Date }): { ok: true; review: ReviewedTrustline } | { ok: false; code: "not_acknowledged" | "expired" | "tampered"; message: string } {
  if (input.acknowledged !== true) return { ok: false, code: "not_acknowledged", message: "Confirm every decoded field before signing." };
  const decoded = decodeUnsignedTrustlineXdr(preview?.unsignedXdr, { source: preview?.source, code: preview?.code, issuer: preview?.issuer, limitStroops: preview?.limitStroops });
  if (!decoded.ok || decoded.value.source !== preview.source || decoded.value.action !== preview.action ||
    decoded.value.code !== preview.code || decoded.value.issuer !== preview.issuer ||
    decoded.value.limitStroops !== preview.limitStroops || decoded.value.feeStroops !== preview.feeStroops ||
    decoded.value.sequence !== preview.sequence || decoded.value.minTime !== preview.minTime || decoded.value.maxTime !== preview.maxTime ||
    preview.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE) {
    return { ok: false, code: "tampered", message: "The displayed trustline no longer matches its unsigned XDR. Build a new preview." };
  }
  const reviewedAt = (input.now ?? (() => new Date()))();
  if (BigInt(Math.floor(reviewedAt.getTime() / 1000)) >= BigInt(preview.maxTime)) return { ok: false, code: "expired", message: "This preview expired. Build a fresh one." };
  const review = Object.freeze({ preview, reviewedAt: reviewedAt.toISOString() });
  trustedReviews.set(review, reviewFingerprint(review));
  return { ok: true, review };
}

export function isReviewedTrustline(value: unknown): value is ReviewedTrustline {
  return typeof value === "object" && value !== null && trustedReviews.has(value) &&
    trustedReviews.get(value) === reviewFingerprint(value as ReviewedTrustline);
}

export function validateSignedTrustline(preview: TrustlinePreview, signedXdr: string): boolean {
  try {
    const unsigned = TransactionBuilder.fromXDR(preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
    const signed = TransactionBuilder.fromXDR(signedXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(unsigned instanceof Transaction) || !(signed instanceof Transaction) ||
      !signed.hash().every((byte, index) => byte === unsigned.hash()[index]) ||
      signed.signatures.length !== 1 ||
      !Keypair.fromPublicKey(preview.source).verify(signed.hash(), signed.signatures[0].signature)) return false;
    return decodeUnsignedTrustlineXdr(signedXdr, { source: preview.source, code: preview.code, issuer: preview.issuer, limitStroops: preview.limitStroops }, { allowSigned: true }).ok;
  } catch { return false; }
}

export interface StoredTrustlineAttempt {
  version: 1;
  attemptId: string;
  intentId: string;
  idempotencyKey: string;
  source: string;
  code: string;
  issuer: string;
  action: TrustlineAction;
  limitStroops: string;
  feeStroops: string;
  sequence: string;
  minTime: string;
  maxTime: string;
  transactionHash: string;
  signedXdr: string;
  createdAt: string;
  broadcastRequested: boolean;
  rejectionReason?: string;
}

function attemptValid(attempt: StoredTrustlineAttempt): boolean {
  try {
    if (attempt.version !== 1 || !isRecord(attempt) || !attempt.attemptId || !attempt.intentId || !attempt.idempotencyKey ||
      !isValidStellarPublicKey(attempt.source) || !CODE_PATTERN.test(attempt.code) || !isValidStellarPublicKey(attempt.issuer) ||
      (attempt.action !== "add" && attempt.action !== "remove") || !/^(0|[1-9]\d*)$/.test(attempt.limitStroops) ||
      !INTEGER.test(attempt.feeStroops) || BigInt(attempt.feeStroops) < MIN_FEE || BigInt(attempt.feeStroops) > MAX_TRUSTLINE_FEE_STROOPS ||
      !SEQUENCE.test(attempt.sequence) || !/^\d+$/.test(attempt.minTime) || !INTEGER.test(attempt.maxTime) ||
      !/^[0-9a-f]{64}$/.test(attempt.transactionHash) || typeof attempt.broadcastRequested !== "boolean" ||
      Number.isNaN(Date.parse(attempt.createdAt))) return false;
    const decoded = decodeUnsignedTrustlineXdr(attempt.signedXdr, { source: attempt.source, code: attempt.code, issuer: attempt.issuer, limitStroops: attempt.limitStroops }, { allowSigned: true });
    if (!decoded.ok || decoded.value.action !== attempt.action || decoded.value.feeStroops !== attempt.feeStroops ||
      decoded.value.sequence !== attempt.sequence || decoded.value.minTime !== attempt.minTime || decoded.value.maxTime !== attempt.maxTime) return false;
    const tx = TransactionBuilder.fromXDR(attempt.signedXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(tx instanceof Transaction) || tx.signatures.length !== 1 ||
      Array.from(tx.hash(), (byte) => byte.toString(16).padStart(2, "0")).join("") !== attempt.transactionHash ||
      !Keypair.fromPublicKey(attempt.source).verify(tx.hash(), tx.signatures[0].signature)) return false;
    return true;
  } catch { return false; }
}

export type TrustlineLookup = { status: "empty" } | { status: "stored"; attempt: StoredTrustlineAttempt } | { status: "invalid"; message: string };
export function readTrustlineAttempt(storage: Pick<Storage, "getItem">, source: string): TrustlineLookup {
  let raw: string | null;
  try { raw = storage.getItem(trustlineAttemptStorageKey(source)); } catch { return { status: "invalid", message: "Browser storage is unavailable." }; }
  if (raw === null) return { status: "empty" };
  if (raw.length > 20_000) return { status: "invalid", message: "The stored trustline attempt is too large to validate." };
  try {
    const attempt = JSON.parse(raw) as StoredTrustlineAttempt;
    if (attempt.source !== source || !attemptValid(attempt)) throw Error("Invalid record");
    return { status: "stored", attempt };
  } catch { return { status: "invalid", message: "A stored trustline attempt could not be validated. Do not create another signed transaction." }; }
}

function writeAttempt(storage: Pick<Storage, "getItem" | "setItem">, attempt: StoredTrustlineAttempt): boolean {
  try {
    const serialized = JSON.stringify(attempt);
    storage.setItem(trustlineAttemptStorageKey(attempt.source), serialized);
    return storage.getItem(trustlineAttemptStorageKey(attempt.source)) === serialized;
  } catch { return false; }
}

function hashHex(hash: Uint8Array): string { return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join(""); }

export type PersistTrustlineResult = { ok: true; attempt: StoredTrustlineAttempt } | { ok: false; code: "invalid" | "storage_unavailable" | "existing_attempt"; message: string };

function persistUnderLock(review: ReviewedTrustline, signedXdr: string, storage: Pick<Storage, "getItem" | "setItem">, now: () => Date): PersistTrustlineResult {
  if (!isReviewedTrustline(review)) return { ok: false, code: "invalid", message: "An in-session reviewed trustline is required." };
  const preview = review.preview;
  try { if (hasOtherTestnetAttempt(storage, preview.source, trustlineAttemptStorageKey(preview.source))) return { ok: false, code: "existing_attempt", message: "Resolve the saved payment, claim, batch or path attempt for this account first." }; } catch { return { ok: false, code: "storage_unavailable", message: "Browser storage is unavailable." }; }
  const existing = readTrustlineAttempt(storage, preview.source);
  if (existing.status === "invalid") return { ok: false, code: "storage_unavailable", message: existing.message };
  if (existing.status === "stored") return { ok: false, code: "existing_attempt", message: "Resolve the saved trustline attempt before signing another." };
  try {
    if (preview.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE || BigInt(preview.maxTime) <= BigInt(Math.floor(now().getTime() / 1000)) || !validateSignedTrustline(preview, signedXdr)) throw Error("Changed envelope");
    const tx = TransactionBuilder.fromXDR(signedXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(tx instanceof Transaction) || tx.fee !== preview.feeStroops || tx.timeBounds?.minTime !== preview.minTime) throw Error("Signed fields changed");
    const attempt: StoredTrustlineAttempt = {
      version: 1,
      attemptId: crypto.randomUUID(), intentId: preview.intentId, idempotencyKey: preview.idempotencyKey,
      source: preview.source, code: preview.code, issuer: preview.issuer, action: preview.action,
      limitStroops: preview.limitStroops, feeStroops: preview.feeStroops, sequence: preview.sequence,
      minTime: preview.minTime, maxTime: preview.maxTime, transactionHash: hashHex(tx.hash()), signedXdr,
      createdAt: now().toISOString(), broadcastRequested: false,
    };
    if (!attemptValid(attempt) || !writeAttempt(storage, attempt)) return { ok: false, code: "storage_unavailable", message: "The signed trustline could not be saved. Nothing was submitted." };
    return { ok: true, attempt };
  } catch { return { ok: false, code: "invalid", message: "The signed envelope did not match the reviewed trustline. Nothing was submitted." }; }
}

export interface PersistTrustlineOptions {
  signal?: AbortSignal;
  storage: Pick<Storage, "getItem" | "setItem">;
  now?: () => Date;
  withLock?: (name: string, work: () => Promise<PersistTrustlineResult>) => Promise<PersistTrustlineResult>;
}
export async function persistSignedTrustlineAttempt(review: ReviewedTrustline, signedXdr: string, options: PersistTrustlineOptions): Promise<PersistTrustlineResult> {
  const lockName = `feyo:testnet:submit:${review.preview.source}`;
  const work = async (): Promise<PersistTrustlineResult> => options.signal?.aborted
    ? { ok: false, code: "invalid", message: "Signing was cancelled. Nothing was submitted." }
    : persistUnderLock(review, signedXdr, options.storage, options.now ?? (() => new Date()));
  if (options.withLock) return options.withLock(lockName, work);
  if (typeof navigator === "undefined" || !navigator.locks?.request) return { ok: false, code: "storage_unavailable", message: "This browser cannot coordinate attempts across tabs." };
  try { return await navigator.locks.request(lockName, { mode: "exclusive" }, work); }
  catch { return { ok: false, code: "storage_unavailable", message: "Could not reserve the trustline attempt across tabs." }; }
}

export type TrustlineOutcome =
  | { status: "verified"; transactionHash: string; ledger: number; accountConfirmed: true }
  | { status: "failed" | "mismatched"; transactionHash: string; message: string }
  | { status: "expired"; transactionHash: string; message: string }
  | { status: "pending"; transactionHash: string; message: string; lookup?: "not_found" | "unavailable"; rejectionReason?: string; httpStatus?: number }
  | { status: "blocked"; message: string };

const RESULT_CODES: Record<string, string> = {
  tx_bad_seq: "Horizon reported tx_bad_seq: the account sequence did not match. An earlier send of this same envelope may have settled; the exact hash decides.",
  tx_too_late: "Horizon reported tx_too_late: the signed envelope had expired.",
  tx_insufficient_fee: "Horizon reported tx_insufficient_fee: the network required a higher fee.",
  op_low_reserve: "Horizon reported op_low_reserve: the account lacked XLM for the new reserve.",
  op_no_trust: "Horizon reported op_no_trust: the expected trustline was not present.",
};

export function describeTrustlineResultCodes(body: unknown): string | undefined {
  if (!isRecord(body) || !isRecord(body.extras) || !isRecord(body.extras.result_codes)) return undefined;
  const code = body.extras.result_codes.transaction;
  if (typeof code !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(code)) return undefined;
  return RESULT_CODES[code] ?? `Horizon reported the result code ${code}; no ledger result was established.`;
}

const resolvedTrustlineOutcomes = new WeakMap<object, string>();
function resolutionIdentity(attempt: StoredTrustlineAttempt): string { return JSON.stringify([attempt.attemptId, attempt.transactionHash, attempt.signedXdr]); }
function resolved(attempt: StoredTrustlineAttempt, outcome: TrustlineOutcome): TrustlineOutcome {
  resolvedTrustlineOutcomes.set(outcome, resolutionIdentity(attempt));
  return outcome;
}

/** Read-only: exact hash first, then a fresh account read for the trustline. */
export async function reconcileTrustlineAttempt(
  attempt: StoredTrustlineAttempt,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal; now?: () => Date } = {}
): Promise<TrustlineOutcome> {
  if (!attemptValid(attempt)) return { status: "blocked", message: "Stored trustline attempt validation failed." };
  const txRead = await readJson(`/transactions/${attempt.transactionHash}`, options);
  if (!txRead.ok) return { status: "pending", transactionHash: attempt.transactionHash, message: txRead.error.code === "cancelled" ? "Tracking was cancelled." : "The exact hash could not be checked. Keep this attempt." };
  if (txRead.status === 404) {
    if (BigInt(Math.floor(((options.now ?? (() => new Date()))().getTime()) / 1000)) > BigInt(attempt.maxTime)) {
      const ledgerRead = await readJson("/ledgers?order=desc&limit=1", options);
      const body = ledgerRead.ok && ledgerRead.status === 200 ? ledgerRead.body : null;
      const records = isRecord(body) && isRecord(body._embedded) && Array.isArray(body._embedded.records) ? body._embedded.records : [];
      const ledger = records.length === 1 ? records[0] : null;
      if (isRecord(ledger) && Number.isSafeInteger(ledger.sequence) && (ledger.sequence as number) > 0 &&
        typeof ledger.closed_at === "string" && Number.isFinite(Date.parse(ledger.closed_at)) && Date.parse(ledger.closed_at) > Number(attempt.maxTime) * 1000) {
        const finalRead = await readJson(`/transactions/${attempt.transactionHash}`, options);
        if (finalRead.ok && finalRead.status === 404) return resolved(attempt, { status: "expired", transactionHash: attempt.transactionHash,
          message: "A Testnet ledger closed after expiry and the exact hash remained absent on a second check." });
        if (finalRead.ok && finalRead.status === 200) return { status: "pending", transactionHash: attempt.transactionHash, lookup: "unavailable", message: "The hash appeared during the expiry check. Recheck its ledger evidence; keep this attempt." };
      }
    }
    return { status: "pending", transactionHash: attempt.transactionHash, lookup: "not_found", message: "No ledger record yet. This may still settle; check the exact hash again." };
  }
  if (txRead.status !== 200) return { status: "pending", transactionHash: attempt.transactionHash, message: `Horizon returned HTTP ${txRead.status}. Keep this attempt.`, httpStatus: txRead.status };
  if (!isRecord(txRead.body) || txRead.body.hash !== attempt.transactionHash || typeof txRead.body.successful !== "boolean" ||
    !Number.isSafeInteger(txRead.body.ledger) || (txRead.body.ledger as number) <= 0 || txRead.body.source_account !== attempt.source || txRead.body.operation_count !== 1 || typeof txRead.body.created_at !== "string" || !Number.isFinite(Date.parse(txRead.body.created_at))) return { status: "mismatched", transactionHash: attempt.transactionHash, message: "Horizon returned malformed transaction evidence." };
  if (!txRead.body.successful) return resolved(attempt, { status: "failed", transactionHash: attempt.transactionHash, message: "Testnet recorded this transaction as failed; no trustline change is verified." });
  const opRead = await readJson(`/transactions/${attempt.transactionHash}/operations?limit=200&order=asc`, options);
  if (!opRead.ok || opRead.status !== 200 || !isRecord(opRead.body) || !isRecord(opRead.body._embedded) || !Array.isArray(opRead.body._embedded.records)) {
    return { status: "pending", transactionHash: attempt.transactionHash, message: "Operation evidence could not be read. Keep this attempt." };
  }
  if (opRead.body._embedded.records.length !== 1) return { status: "mismatched", transactionHash: attempt.transactionHash, message: "The transaction did not contain exactly one operation." };
  const op = opRead.body._embedded.records[0];
  if (!isRecord(op) || op.type !== "change_trust" || op.transaction_hash !== attempt.transactionHash || op.transaction_successful !== true ||
    op.source_account !== attempt.source || op.asset_code !== attempt.code || op.asset_issuer !== attempt.issuer ||
    op.asset_type !== (attempt.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12") ||
    typeof op.limit !== "string" || !DECIMAL.test(op.limit) || decimalToStroops(op.limit).toString() !== attempt.limitStroops) {
    return { status: "mismatched", transactionHash: attempt.transactionHash, message: "The successful operation was not the reviewed changeTrust for this exact asset and limit." };
  }
  const accountRead = await readJson(`/accounts/${encodeURIComponent(attempt.source)}`, options);
  if (!accountRead.ok || accountRead.status !== 200 || !isRecord(accountRead.body) || accountRead.body.account_id !== attempt.source) return { status: "pending", transactionHash: attempt.transactionHash, message: "The account could not be reread after submission. Keep this attempt." };
  const state = trustlineState(accountRead.body, attempt.code, attempt.issuer);
  if ("code" in state) return { status: "pending", transactionHash: attempt.transactionHash, message: "The reread account response was malformed. Keep this attempt." };
  if (state.present !== (attempt.action === "add") || (attempt.action === "add" && (!state.limit || decimalToStroops(state.limit).toString() !== attempt.limitStroops))) return { status: "mismatched", transactionHash: attempt.transactionHash, message: "The account reread did not show the expected trustline state." };
  return resolved(attempt, { status: "verified", transactionHash: attempt.transactionHash, ledger: txRead.body.ledger as number, accountConfirmed: true });
}

export interface SubmitTrustlineOptions {
  storage: Pick<Storage, "getItem" | "setItem">;
  confirmWallet: () => Promise<boolean>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
  submissionTimeoutMs?: number;
  withLock?: (name: string, work: () => Promise<TrustlineOutcome>) => Promise<TrustlineOutcome>;
}

async function submitUnderLock(attempt: StoredTrustlineAttempt, options: SubmitTrustlineOptions): Promise<TrustlineOutcome> {
  try { if (hasOtherTestnetAttempt(options.storage, attempt.source, trustlineAttemptStorageKey(attempt.source))) return { status: "blocked", message: "Resolve the saved payment or other signed attempt first. Nothing was submitted." }; } catch { return { status: "blocked", message: "Browser storage is unavailable." }; }
  const stored = readTrustlineAttempt(options.storage, attempt.source);
  if (stored.status !== "stored" || stored.attempt.attemptId !== attempt.attemptId || stored.attempt.signedXdr !== attempt.signedXdr) return { status: "blocked", message: "The saved attempt changed or is unavailable." };
  if (!(await options.confirmWallet())) return { status: "blocked", message: "The active wallet account or network changed. Nothing was submitted." };
  if (options.signal?.aborted) return { status: "blocked", message: "Submission was cancelled before a network request." };
  const existing = await reconcileTrustlineAttempt(attempt, options);
  if (existing.status !== "pending" || existing.lookup !== "not_found") return existing;
  if (isSavedAttemptFromBeforeReset(options.storage, stored.attempt.createdAt)) return { status: "blocked", message: "This saved attempt is from before the reset and cannot be submitted on the new Testnet." };
  const sequence = await readTestnetSourceSequence(attempt.source, { fetchImpl: options.fetchImpl, signal: options.signal });
  if (!sequence.ok || BigInt(sequence.sequence) + BigInt(1) !== BigInt(attempt.sequence)) return { status: "blocked", message: "The source sequence is unavailable or changed. Check the original hash; no new envelope was sent." };
  const accountRead = await readJson(`/accounts/${encodeURIComponent(attempt.source)}`, options);
  if (!accountRead.ok || accountRead.status !== 200) return { status: "blocked", message: "The account could not be rechecked before broadcast." };
  const state = trustlineState(accountRead.body, attempt.code, attempt.issuer);
  if ("code" in state) return { status: "blocked", message: "The account response was malformed before broadcast." };
  if (state.present === (attempt.action === "add")) return { status: "blocked", message: "The trustline state changed after preview. No POST was sent; build a fresh preview." };
  if (attempt.action === "remove" && (decimalToStroops(state.balance) > BigInt(0) || BigInt(state.liabilities) > BigInt(0))) return { status: "blocked", message: "The trustline now holds a balance or liabilities. No POST was sent." };
  const sourceContext = parseSource(accountRead.body, attempt.source);
  const reserveRead = await readJson("/ledgers?order=desc&limit=1", options);
  const reserve = reserveRead.ok && reserveRead.status === 200 ? parseLedger(reserveRead.body) : fail("reserve_unavailable", "Reserve unavailable");
  if ("code" in sourceContext || "code" in reserve || BigInt(sourceContext.sequence) + BigInt(1) !== BigInt(attempt.sequence)) return { status: "blocked", message: "Source policy, sequence or reserve could not be confirmed before broadcast." };
  const required = (BigInt(sourceContext.reserveEntries) + (attempt.action === "add" ? BigInt(1) : BigInt(0))) * reserve.reserve + BigInt(attempt.feeStroops) + sourceContext.sellingLiabilities;
  if (decimalToStroops(sourceContext.nativeBalance) < required) return { status: "blocked", message: "Not enough spendable XLM for the current reserves, liabilities and signed fee. No POST was sent." };
  if (!(await options.confirmWallet()) || options.signal?.aborted) return { status: "blocked", message: "The wallet changed or submission was cancelled before broadcast." };
  if (BigInt(attempt.maxTime) <= BigInt(Math.floor((options.now ?? (() => new Date()))().getTime() / 1000))) return { status: "pending", transactionHash: attempt.transactionHash, message: "The envelope expired with no confirmed result. Check the exact hash." };
  if (!writeAttempt(options.storage, { ...attempt, broadcastRequested: true })) return { status: "blocked", message: "Could not record the broadcast request. Nothing was submitted." };
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.submissionTimeoutMs ?? 12_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) return { status: "blocked", message: "Invalid submission deadline. Nothing was submitted." };
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let postStatus = 0;
  let rejectionReason: string | undefined;
  try {
    const posting = fetchImpl(`${STELLAR_TESTNET_HORIZON_URL}/transactions`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ tx: attempt.signedXdr }), signal: controller.signal,
    }).then(async (response) => {
      postStatus = response.status;
      if (!response.ok && response.status === 400) {
        try { rejectionReason = describeTrustlineResultCodes(await limitedJson(response, controller.signal, 32_000)); } catch { /* no reason */ }
      }
    }).catch(() => undefined);
    const deadline = new Promise<void>((resolve) => { timer = setTimeout(() => { abort(); resolve(); }, timeoutMs); });
    await Promise.race([posting, deadline]);
  } catch { /* ambiguous outcomes stay pending */ }
  finally { if (timer) clearTimeout(timer); options.signal?.removeEventListener("abort", abort); }
  const outcome = await reconcileTrustlineAttempt(attempt, options);
  if (outcome.status === "pending" && (rejectionReason || postStatus)) {
    return { ...outcome, ...(rejectionReason ? { rejectionReason } : {}), ...(postStatus ? { httpStatus: postStatus } : {}) };
  }
  return outcome;
}

export async function submitPersistedTrustlineAttempt(attempt: StoredTrustlineAttempt, options: SubmitTrustlineOptions): Promise<TrustlineOutcome> {
  const lockName = `feyo:testnet:submit:${attempt.source}`;
  if (options.withLock) return options.withLock(lockName, () => submitUnderLock(attempt, options));
  if (typeof navigator === "undefined" || !navigator.locks?.request) return { status: "blocked", message: "This browser cannot coordinate attempts across tabs." };
  return await navigator.locks.request(lockName, { mode: "exclusive" }, () => submitUnderLock(attempt, options));
}

/** Only a fresh, in-process ledger outcome may clear the matching saved attempt. */
export async function clearResolvedTrustlineAttempt(attempt: StoredTrustlineAttempt, outcome: TrustlineOutcome, options: {
  storage: Pick<Storage, "getItem" | "removeItem">;
  withLock?: (name: string, work: () => Promise<boolean>) => Promise<boolean>;
}): Promise<boolean> {
  const work = async () => {
    if (!["verified", "failed", "expired"].includes(outcome.status) || resolvedTrustlineOutcomes.get(outcome) !== resolutionIdentity(attempt)) return false;
    const current = readTrustlineAttempt(options.storage, attempt.source);
    if (current.status !== "stored" || resolutionIdentity(current.attempt) !== resolutionIdentity(attempt)) return false;
    try { options.storage.removeItem(trustlineAttemptStorageKey(attempt.source)); return options.storage.getItem(trustlineAttemptStorageKey(attempt.source)) === null; } catch { return false; }
  };
  if (options.withLock) return options.withLock(`feyo:testnet:submit:${attempt.source}`, work);
  if (typeof navigator === "undefined" || !navigator.locks?.request) return false;
  return navigator.locks.request(`feyo:testnet:submit:${attempt.source}`, { mode: "exclusive" }, work);
}

/** Dedicated trustline signer; the payment signer never accepts a changeTrust review. */
export async function signReviewedTrustline(
  review: ReviewedTrustline,
  provider: WalletProvider,
  getWalletState: () => WalletState,
  options: { approved?: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch; now?: () => Date } = {},
  walletName = "your wallet",
): Promise<{ ok: true; signedXdr: string } | { ok: false; code: string; message: string }> {
  const no = (code: string, message: string) => ({ ok: false as const, code, message });
  if (options.approved !== true) return no("not_approved", `Choose Sign in ${walletName} after reviewing the trustline.`);
  if (!isReviewedTrustline(review)) return no("not_reviewed", "A current in-session trustline review is required.");
  const preview = review.preview;
  const decoded = decodeUnsignedTrustlineXdr(preview.unsignedXdr, { source: preview.source, code: preview.code, issuer: preview.issuer, limitStroops: preview.limitStroops });
  const now = (options.now ?? (() => new Date()))();
  if (!decoded.ok || decoded.value.action !== preview.action || decoded.value.feeStroops !== preview.feeStroops ||
    decoded.value.sequence !== preview.sequence || decoded.value.maxTime !== preview.maxTime ||
    BigInt(preview.sourceAccountSequence) + BigInt(1) !== BigInt(preview.sequence) ||
    BigInt(Math.floor(now.getTime() / 1000)) >= BigInt(preview.maxTime)) return no("stale_preview", "The reviewed trustline no longer matches its unsigned XDR or has expired.");
  if (options.signal?.aborted) return no("cancelled", "Signing was cancelled.");
  if (!provider.signTransaction) return no("wallet_unavailable", `${walletName} signing is unavailable.`);
  const checkWallet = async () => {
    const state = getWalletState();
    if (state.status !== "connected" || state.account?.address !== preview.source) return no("account_changed", "The connected account changed. Build a fresh preview.");
    if (state.account.network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE) return no("wrong_network", `${walletName} must be on Stellar Testnet.`);
    try {
      const [connection, address, network] = await Promise.all([provider.isConnected(), provider.getAddress(), provider.getNetworkDetails ? provider.getNetworkDetails() : provider.getNetwork()]);
      if (connection.error || !connection.isConnected || address.error || address.address !== preview.source ||
        network.error || network.network.toUpperCase() !== "TESTNET" || network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE) return no("account_changed", `The active ${walletName} account or network changed.`);
      return null;
    } catch { return no("wallet_unavailable", `Could not confirm the active ${walletName} account and network.`); }
  };
  const before = await checkWallet();
  if (before) return before;
  const sequence = await readTestnetSourceSequence(preview.source, { fetchImpl: options.fetchImpl, signal: options.signal });
  if (!sequence.ok || sequence.sequence !== preview.sourceAccountSequence) return no("sequence_changed", "The source sequence changed. Build a fresh preview.");
  const active = await checkWallet();
  if (active) return active;
  if (options.signal?.aborted) return no("cancelled", "Signing was cancelled.");
  if (BigInt(Math.floor((options.now ?? (() => new Date()))().getTime() / 1000)) >= BigInt(preview.maxTime)) return no("stale_preview", "The trustline preview expired before signing.");
  try {
    const result = await provider.signTransaction(preview.unsignedXdr, { networkPassphrase: STELLAR_TESTNET_PASSPHRASE, address: preview.source });
    if (options.signal?.aborted) return no("cancelled", "Signing was cancelled.");
    const after = await checkWallet();
    if (after) return after;
    if (options.signal?.aborted) return no("cancelled", "Signing was cancelled.");
    if (BigInt(Math.floor((options.now ?? (() => new Date()))().getTime() / 1000)) >= BigInt(preview.maxTime)) return no("stale_preview", "The trustline preview expired during signing.");
    if (result.error) return no(result.error.code === -4 ? "user_rejected" : "provider_failed", result.error.code === -4 ? `Signing was declined in ${walletName}. Nothing was submitted.` : `${walletName} could not sign the reviewed trustline.`);
    if (result.signerAddress !== preview.source || !result.signedTxXdr || !validateSignedTrustline(preview, result.signedTxXdr)) return no("invalid_signature", `${walletName} returned a changed trustline or invalid signature.`);
    const sequenceAfter = await readTestnetSourceSequence(preview.source, { fetchImpl: options.fetchImpl, signal: options.signal });
    if (!sequenceAfter.ok || sequenceAfter.sequence !== preview.sourceAccountSequence) return no("sequence_changed", "The source sequence changed during signing. Do not submit.");
    if (options.signal?.aborted || getWalletState().account?.address !== preview.source || getWalletState().account?.network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE) return no("cancelled", "The wallet context changed during signing.");
    return { ok: true, signedXdr: result.signedTxXdr };
  } catch { return no("provider_failed", `${walletName} could not sign the reviewed trustline.`); }
}

