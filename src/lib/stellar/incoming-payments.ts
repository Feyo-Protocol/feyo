import type { Result } from "../result";
import { parsePaymentAmount } from "../payments/money";
import { isValidStellarPublicKey, parseStellarDestination } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";

/**
 * Read-only list of classic payments received by a Testnet account.
 *
 * A listed row is NOT a receipt: only the exact-hash verifier can produce payment evidence.
 * Request links carry no unique reference, so a match means "matches this amount and asset",
 * never "invoice paid". Amounts stay decimal strings / BigInt stroops.
 */

/** Native XLM, or an issued asset named by its exact code and issuer. */
export type IncomingAsset = { type: "native"; code: "XLM" } | { type: "issued"; code: string; issuer: string };

/** One successful classic payment listed by Horizon for an account. It is not a receipt for an order. */
export interface IncomingPayment {
  /** Horizon operation ID; unique per payment operation. */
  operationId: string;
  pagingToken: string;
  transactionHash: string;
  from: string;
  to: string;
  /** Horizon decimal string, never a floating-point number. */
  amount: string;
  asset: IncomingAsset;
  createdAt: string;
}

/** Records that were read but deliberately not listed. */
export interface LeftOutCounts {
  outgoing: number;
  path_payment: number;
  create_account: number;
  failed: number;
  other: number;
  /** Records that should be incoming payments but could not be parsed strictly. */
  malformed: number;
}

export interface IncomingPaymentPage {
  payments: IncomingPayment[];
  leftOut: LeftOutCounts;
  /** Paging token of the oldest record read, or null when Horizon returned no more records. */
  nextCursor: string | null;
}

export type IncomingPaymentsErrorCode = "invalid_address" | "unfunded_account" | "rate_limited" | "unavailable" | "malformed_response";

export interface IncomingPaymentsError {
  code: IncomingPaymentsErrorCode;
  message: string;
}

export interface FetchIncomingPaymentsOptions {
  fetchImpl?: typeof fetch;
  horizonUrl?: string;
  signal?: AbortSignal;
  /** One deadline for both the HTTP request and response-body read. */
  timeoutMs?: number;
  /** Opaque Horizon paging token: the page continues with records OLDER than this one. */
  cursor?: string;
  limit?: number;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 200;
const HASH = /^[0-9a-f]{64}$/;
const OPERATION_ID = /^[0-9]{1,20}$/;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;
const AMOUNT = /^(?:0|[1-9]\d*)\.\d{7}$/;

export function emptyLeftOut(): LeftOutCounts {
  return { outgoing: 0, path_payment: 0, create_account: 0, failed: 0, other: 0, malformed: 0 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAsset(record: Record<string, unknown>): IncomingAsset | null {
  if (record.asset_type === "native") {
    return record.asset_code === undefined && record.asset_issuer === undefined ? { type: "native", code: "XLM" } : null;
  }
  if (record.asset_type !== "credit_alphanum4" && record.asset_type !== "credit_alphanum12") return null;
  const code = record.asset_code;
  const issuer = record.asset_issuer;
  if (typeof code !== "string" || !ASSET_CODE.test(code) || !isValidStellarPublicKey(issuer)) return null;
  if ((record.asset_type === "credit_alphanum4") !== (code.length <= 4)) return null;
  return { type: "issued", code, issuer };
}

type Classified = { kind: "payment"; payment: IncomingPayment } | { kind: keyof LeftOutCounts };

function parsePaymentDestination(record: Record<string, unknown>): ReturnType<typeof parseStellarDestination> {
  const legacy = parseStellarDestination(record.to);
  if (!legacy) return null;
  if (record.to_muxed === undefined && record.to_muxed_id === undefined) return legacy;
  if (typeof record.to_muxed !== "string") return null;
  const muxed = parseStellarDestination(record.to_muxed);
  if (!muxed || muxed.baseAddress !== legacy.baseAddress) return null;
  if (record.to_muxed_id !== undefined) {
    const id = typeof record.to_muxed_id === "string" && /^(?:0|[1-9]\d{0,19})$/.test(record.to_muxed_id)
      ? record.to_muxed_id
      : typeof record.to_muxed_id === "number" && Number.isSafeInteger(record.to_muxed_id) && record.to_muxed_id >= 0
        ? String(record.to_muxed_id)
        : null;
    if (id === null || id !== (muxed.muxedId ?? "0")) return null;
  }
  return muxed;
}

/** Strictly classifies one Horizon `/payments` record for `account`. */
export function classifyPaymentRecord(record: unknown, account: string): Classified {
  if (!isRecord(record)) return { kind: "malformed" };
  if (record.transaction_successful === false) return { kind: "failed" };
  if (record.type === "create_account") return { kind: "create_account" };
  if (record.type === "path_payment_strict_receive" || record.type === "path_payment_strict_send") return { kind: "path_payment" };
  if (record.type !== "payment") return { kind: "other" };
  if (record.transaction_successful !== true) return { kind: "malformed" };
  const { id, paging_token, transaction_hash, from, amount, created_at } = record;
  const destination = parsePaymentDestination(record);
  if (!isValidStellarPublicKey(from) || !destination) return { kind: "malformed" };
  if (destination.baseAddress !== account) return { kind: from === account ? "outgoing" : "malformed" };
  if (from === account) return { kind: "outgoing" };
  if (typeof id !== "string" || !OPERATION_ID.test(id) || paging_token !== id) return { kind: "malformed" };
  if (typeof transaction_hash !== "string" || !HASH.test(transaction_hash)) return { kind: "malformed" };
  if (typeof amount !== "string" || !AMOUNT.test(amount) || !parsePaymentAmount(amount).ok) return { kind: "malformed" };
  if (typeof created_at !== "string" || Number.isNaN(Date.parse(created_at))) return { kind: "malformed" };
  const asset = parseAsset(record);
  if (!asset) return { kind: "malformed" };
  return { kind: "payment", payment: { operationId: id, pagingToken: paging_token, transactionHash: transaction_hash, from, to: destination.address, amount, asset, createdAt: created_at } };
}

/** Parses a Horizon `/accounts/{id}/payments?order=desc` page. One bad record is counted, never hides the others. */
export function parseIncomingPaymentPage(payload: unknown, account: string): Result<IncomingPaymentPage, IncomingPaymentsError> {
  const records = isRecord(payload) && isRecord(payload._embedded) ? payload._embedded.records : undefined;
  if (!Array.isArray(records)) return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon returned an unexpected payments page." } };
  const leftOut = emptyLeftOut();
  const payments: IncomingPayment[] = [];
  let lastToken: string | null = null;
  for (const record of records) {
    if (isRecord(record) && typeof record.paging_token === "string" && record.paging_token) lastToken = record.paging_token;
    const classified = classifyPaymentRecord(record, account);
    if (classified.kind === "payment") payments.push(classified.payment);
    else leftOut[classified.kind] += 1;
  }
  return { ok: true, value: { payments, leftOut, nextCursor: records.length === 0 ? null : lastToken } };
}

/** Reads one page of payments for `account`, newest first. `cursor` continues with older records. */
export async function fetchIncomingPayments(account: string, options: FetchIncomingPaymentsOptions = {}): Promise<Result<IncomingPaymentPage, IncomingPaymentsError>> {
  if (!isValidStellarPublicKey(account)) return { ok: false, error: { code: "invalid_address", message: "Connect a valid Testnet account first." } };
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const url = new URL(`${options.horizonUrl ?? STELLAR_TESTNET_HORIZON_URL}/accounts/${account}/payments`);
  url.searchParams.set("order", "desc");
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("include_failed", "false");
  if (options.cursor !== undefined) {
    if (!/^[0-9]{1,20}(?:-[0-9]{1,20})?$/.test(options.cursor)) return { ok: false, error: { code: "invalid_address", message: "Invalid paging cursor." } };
    url.searchParams.set("cursor", options.cursor);
  }
  const unavailable = (message: string): Result<IncomingPaymentPage, IncomingPaymentsError> => ({ ok: false, error: { code: "unavailable", message } });
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) return unavailable("The payment lookup time limit is invalid.");
  if (options.signal?.aborted) return unavailable("Payment lookup cancelled. You can try again.");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const interrupted = new Promise<Result<IncomingPaymentPage, IncomingPaymentsError>>((resolve) => {
      cancel = () => {
        controller.abort();
        resolve(unavailable("Payment lookup cancelled. You can try again."));
      };
      options.signal?.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => {
        controller.abort();
        resolve(unavailable("Testnet Horizon payment lookup timed out. Try again."));
      }, timeoutMs);
    });
    const read = (async (): Promise<Result<IncomingPaymentPage, IncomingPaymentsError>> => {
      let response: Response;
      try {
        response = await (options.fetchImpl ?? globalThis.fetch.bind(globalThis))(url.toString(), { headers: { Accept: "application/hal+json, application/json" }, signal: controller.signal });
      } catch {
        return { ok: false, error: { code: "unavailable", message: "Testnet Horizon could not be reached. Try again." } };
      }
      if (response.status === 404) return { ok: false, error: { code: "unfunded_account", message: "This account is not funded on Testnet yet, so it has no payments." } };
      if (response.status === 429) return { ok: false, error: { code: "rate_limited", message: "Testnet Horizon is rate limiting requests. Wait a moment, then try again." } };
      if (!response.ok) return { ok: false, error: { code: "unavailable", message: `Testnet Horizon answered with HTTP ${response.status}. Try again later.` } };
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon returned an unreadable payments page." } };
      }
      return parseIncomingPaymentPage(payload, account);
    })();
    // A transport or body reader may ignore abort; the caller still finishes.
    return await Promise.race([read, interrupted]);
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel) options.signal?.removeEventListener("abort", cancel);
    controller.abort();
  }
}

export interface IncomingPaymentList {
  payments: IncomingPayment[];
  leftOut: LeftOutCounts;
  nextCursor: string | null;
}

/**
 * Appends an older page. Pages are cursor-based (newest first), so payments that arrive between
 * requests cannot shift later pages; operation IDs are de-duplicated as a second guard.
 */
export function appendPage(list: IncomingPaymentList | null, page: IncomingPaymentPage): IncomingPaymentList {
  const seen = new Set(list?.payments.map((p) => p.operationId));
  const leftOut = { ...(list?.leftOut ?? emptyLeftOut()) };
  for (const key of Object.keys(leftOut) as (keyof LeftOutCounts)[]) leftOut[key] += page.leftOut[key];
  return {
    payments: [...(list?.payments ?? []), ...page.payments.filter((p) => !seen.has(p.operationId))],
    leftOut,
    nextCursor: page.nextCursor,
  };
}

export interface PaymentFilter {
  asset: IncomingAsset;
  amount: string;
}

/** Exact asset identity (code AND issuer) and exact amount in stroops. */
export function matchesAmountAndAsset(payment: IncomingPayment, filter: PaymentFilter): boolean {
  const wanted = parsePaymentAmount(filter.amount);
  const actual = parsePaymentAmount(payment.amount);
  if (!wanted.ok || !actual.ok || wanted.value.minorUnits !== actual.value.minorUnits) return false;
  if (payment.asset.type !== filter.asset.type || payment.asset.code !== filter.asset.code) return false;
  return payment.asset.type === "native" || (filter.asset.type === "issued" && payment.asset.issuer === filter.asset.issuer);
}
