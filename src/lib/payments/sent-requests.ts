import { matchesAmountAndAsset, type IncomingAsset, type IncomingPayment } from "../stellar/incoming-payments";
import { createTestnetPaymentRequest, isIssuedRequestAsset, isRequestExpired, type TestnetPaymentRequest } from "./request";

export const SENT_REQUESTS_STORAGE_KEY = "feyo.testnet.sent-requests.v1";
export const MAX_SENT_REQUESTS = 50;
const MAX_STORAGE_LENGTH = 100_000;
const ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;

export type SentRequestStatus = "open" | "expired" | "closed";

export interface SentRequestRecord {
  readonly id: string;
  readonly request: TestnetPaymentRequest;
  readonly createdAt: string;
  readonly closedAt?: string;
}

export interface ParsedSentRequests {
  readonly requests: SentRequestRecord[];
  readonly damaged: boolean;
}

function isCanonicalIso(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateStoredRequest(value: unknown): TestnetPaymentRequest | null {
  if (!isRecord(value) || value.network !== "testnet") return null;
  const keys = Object.keys(value);
  const allowed = new Set(["destination", "amount", "network", "asset", "expiresAt"]);
  if (keys.some((key) => !allowed.has(key))) return null;
  if (typeof value.destination !== "string" || typeof value.amount !== "string") return null;
  let asset: TestnetPaymentRequest["asset"];
  if (value.asset === "XLM") {
    asset = "XLM";
  } else if (isRecord(value.asset)) {
    const assetKeys = Object.keys(value.asset);
    if (assetKeys.length !== 2 || typeof value.asset.code !== "string" || typeof value.asset.issuer !== "string") return null;
    asset = { code: value.asset.code, issuer: value.asset.issuer };
  } else {
    return null;
  }
  if (value.expiresAt !== undefined && typeof value.expiresAt !== "string") return null;
  const checked = createTestnetPaymentRequest(
    value.destination,
    value.amount,
    asset,
    value.expiresAt !== undefined ? { expiresAt: value.expiresAt } : undefined,
  );
  return checked.ok ? checked.request : null;
}

function validateSentRequestRecord(value: unknown): SentRequestRecord | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  const allowed = new Set(["id", "request", "createdAt", "closedAt"]);
  if (keys.some((key) => !allowed.has(key))) return null;
  if (typeof value.id !== "string" || !ID_PATTERN.test(value.id)) return null;
  if (!isCanonicalIso(value.createdAt)) return null;
  if (value.closedAt !== undefined && !isCanonicalIso(value.closedAt)) return null;
  const request = validateStoredRequest(value.request);
  if (!request) return null;
  return Object.freeze({
    id: value.id,
    request,
    createdAt: value.createdAt,
    ...(value.closedAt !== undefined ? { closedAt: value.closedAt } : {}),
  });
}

/**
 * Parses saved sent requests from browser storage. Damaged records or corrupt JSON
 * never throw or block creating new requests.
 */
export function parseSentRequests(raw: string | null): ParsedSentRequests {
  if (raw === null || raw === "") return { requests: [], damaged: false };
  if (raw.length > MAX_STORAGE_LENGTH) return { requests: [], damaged: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { requests: [], damaged: true };
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.requests) || Object.keys(parsed).length !== 2) {
    return { requests: [], damaged: true };
  }
  let damaged = parsed.requests.length > MAX_SENT_REQUESTS;
  const seen = new Set<string>();
  const valid: SentRequestRecord[] = [];
  for (const item of parsed.requests.slice(0, MAX_SENT_REQUESTS)) {
    const record = validateSentRequestRecord(item);
    if (!record || seen.has(record.id)) {
      damaged = true;
      continue;
    }
    seen.add(record.id);
    valid.push(record);
  }
  return { requests: valid, damaged };
}

export function serializeSentRequests(requests: readonly SentRequestRecord[]): string {
  return JSON.stringify({ version: 1, requests: requests.slice(0, MAX_SENT_REQUESTS) });
}

export function readSentRequests(storage: Pick<Storage, "getItem"> | null | undefined): ParsedSentRequests {
  if (!storage) return { requests: [], damaged: false };
  try {
    return parseSentRequests(storage.getItem(SENT_REQUESTS_STORAGE_KEY));
  } catch {
    return { requests: [], damaged: true };
  }
}

export function writeSentRequests(
  storage: Pick<Storage, "setItem"> | null | undefined,
  requests: readonly SentRequestRecord[],
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SENT_REQUESTS_STORAGE_KEY, serializeSentRequests(requests));
    return true;
  } catch {
    return false;
  }
}

export function createSentRequestRecord(
  request: TestnetPaymentRequest,
  nowMs = Date.now(),
  id = globalThis.crypto?.randomUUID?.() ?? `req-${nowMs}-${Math.random().toString(36).slice(2, 10)}`,
): SentRequestRecord {
  const checked = createTestnetPaymentRequest(
    request.destination,
    request.amount,
    request.asset,
    request.expiresAt !== undefined ? { expiresAt: request.expiresAt } : undefined,
  );
  if (!checked.ok) throw new Error(checked.message);
  if (!ID_PATTERN.test(id)) throw new Error("Invalid sent request ID.");
  const createdAt = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
  return Object.freeze({
    id,
    request: checked.request,
    createdAt,
  });
}

export function addSentRequest(
  list: readonly SentRequestRecord[],
  record: SentRequestRecord,
): SentRequestRecord[] {
  return [record, ...list.filter((entry) => entry.id !== record.id)].slice(0, MAX_SENT_REQUESTS);
}

export function closeSentRequest(
  list: readonly SentRequestRecord[],
  id: string,
  nowMs = Date.now(),
): SentRequestRecord[] {
  const closedAt = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
  return list.map((entry) => {
    if (entry.id !== id || entry.closedAt !== undefined) return entry;
    return Object.freeze({ ...entry, closedAt });
  });
}

export function removeSentRequest(list: readonly SentRequestRecord[], id: string): SentRequestRecord[] {
  return list.filter((entry) => entry.id !== id);
}

export function sentRequestStatus(record: SentRequestRecord, nowMs = Date.now()): SentRequestStatus {
  if (record.closedAt !== undefined) return "closed";
  if (isRequestExpired(record.request, nowMs)) return "expired";
  return "open";
}

export interface SentRequestPaymentMatch {
  readonly payment: IncomingPayment;
  readonly lateAfterExpiry: boolean;
  readonly beforeLocalCreation: boolean;
}

/**
 * Finds possible matching incoming payments for a sent request. Because Stellar Testnet
 * does not enforce request expiry or attach request IDs, late payments still arrive and remain visible.
 */
export function findPossibleRequestMatches(
  record: SentRequestRecord,
  payments: readonly IncomingPayment[],
): SentRequestPaymentMatch[] {
  const asset: IncomingAsset = isIssuedRequestAsset(record.request.asset)
    ? { type: "issued", code: record.request.asset.code, issuer: record.request.asset.issuer }
    : { type: "native", code: "XLM" };
  const createdMs = Date.parse(record.createdAt);
  const expiresMs = record.request.expiresAt !== undefined ? Date.parse(record.request.expiresAt) : NaN;
  const matches: SentRequestPaymentMatch[] = [];
  for (const payment of payments) {
    if (payment.to !== record.request.destination) continue;
    if (!matchesAmountAndAsset(payment, { asset, amount: record.request.amount })) continue;
    const paymentMs = Date.parse(payment.createdAt);
    matches.push({
      payment,
      lateAfterExpiry: Number.isFinite(expiresMs) && Number.isFinite(paymentMs) && paymentMs > expiresMs,
      beforeLocalCreation: Number.isFinite(createdMs) && Number.isFinite(paymentMs) && paymentMs < createdMs,
    });
  }
  return matches;
}
