import { ACCOUNT_RPC_URL } from "./rpc-accounts";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";

/**
 * Read-only status of Stellar Testnet's public services. Information only: it never blocks or
 * allows a payment. Anything that cannot be read as expected is "unknown", never "working".
 */

export type ServiceState = "working" | "slow" | "unavailable" | "unknown";

export interface ServiceStatus {
  service: "Horizon" | "Stellar RPC";
  state: ServiceState;
  /** Plain words, so the state is never conveyed by color alone. */
  label: string;
  latestLedger?: number;
  ledgerAgeSeconds?: number;
  /** Typical fee in stroops, as a decimal string. */
  typicalFeeStroops?: string;
}

export const WORKING_MAX_AGE_MS = 30_000;
const CLOCK_TOLERANCE_MS = 60_000;
const TIMEOUT_MS = 8_000;
/** An answer slower than this is "slow", even when its data is current. */
export const SLOW_RESPONSE_MS = 4_000;
/** Ledgers close about every five seconds, so this is roughly the same 30 seconds as above. */
export const MAX_LEDGERS_BEHIND = 6;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const digits = (value: unknown): value is string => typeof value === "string" && /^[0-9]{1,20}$/.test(value);

export function parseLatestLedger(payload: unknown): { sequence: number; closedAtMs: number } | null {
  const records = isRecord(payload) && isRecord(payload._embedded) ? payload._embedded.records : undefined;
  const record = Array.isArray(records) ? records[0] : undefined;
  if (!isRecord(record) || typeof record.sequence !== "number" || !Number.isSafeInteger(record.sequence) || record.sequence < 1) return null;
  const closedAtMs = typeof record.closed_at === "string" ? Date.parse(record.closed_at) : NaN;
  return Number.isNaN(closedAtMs) ? null : { sequence: record.sequence, closedAtMs };
}

export function parseTypicalFee(payload: unknown): string | null {
  const charged = isRecord(payload) ? payload.fee_charged : undefined;
  return isRecord(charged) && digits(charged.p50) ? charged.p50 : null;
}

/**
 * Age of a ledger. The server's own clock (HTTP Date header) is preferred, so a wrong computer clock
 * cannot make a fresh ledger look old. A ledger from the future beyond a small tolerance is unknown.
 */
export function ledgerAgeMs(closedAtMs: number, localNowMs: number, serverNowMs?: number): number | null {
  const age = (serverNowMs ?? localNowMs) - closedAtMs;
  return age < -CLOCK_TOLERANCE_MS ? null : Math.max(0, age);
}

const label = (service: ServiceStatus["service"], state: ServiceState) =>
  `${service}: ${{ working: "working", slow: "slow or behind", unavailable: "unavailable", unknown: "unknown" }[state]}`;
const status = (service: ServiceStatus["service"], state: ServiceState, extra: Partial<ServiceStatus> = {}): ServiceStatus => ({ service, state, label: label(service, state), ...extra });

async function getJson(fetchImpl: typeof fetch, url: string, init?: RequestInit): Promise<{ body: unknown; date?: number } | "unavailable" | "malformed"> {
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return "unavailable";
  }
  if (!response.ok) return "unavailable";
  try {
    const header = response.headers.get("date");
    const date = header ? Date.parse(header) : NaN;
    return { body: await response.json(), date: Number.isNaN(date) ? undefined : date };
  } catch {
    return "malformed";
  }
}

export async function readHorizonStatus(options: { fetchImpl?: typeof fetch; now?: () => number } = {}): Promise<ServiceStatus> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  const startedAt = now();
  const [ledger, fees] = await Promise.all([
    getJson(fetchImpl, `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`),
    getJson(fetchImpl, `${STELLAR_TESTNET_HORIZON_URL}/fee_stats`),
  ]);
  if (ledger === "unavailable") return status("Horizon", "unavailable");
  if (ledger === "malformed") return status("Horizon", "unknown");
  const parsed = parseLatestLedger(ledger.body);
  if (!parsed) return status("Horizon", "unknown");
  const slowAnswer = now() - startedAt > SLOW_RESPONSE_MS;
  const age = ledgerAgeMs(parsed.closedAtMs, now(), ledger.date);
  if (age === null) return status("Horizon", "unknown", { latestLedger: parsed.sequence });
  const fee = typeof fees === "object" ? parseTypicalFee(fees.body) : null;
  return status("Horizon", age <= WORKING_MAX_AGE_MS && !slowAnswer ? "working" : "slow", {
    latestLedger: parsed.sequence,
    ledgerAgeSeconds: Math.round(age / 1000),
    ...(fee ? { typicalFeeStroops: fee } : {}),
  });
}

export async function readRpcStatus(options: { fetchImpl?: typeof fetch; now?: () => number } = {}): Promise<ServiceStatus> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const read = await getJson(options.fetchImpl ?? globalThis.fetch.bind(globalThis), ACCOUNT_RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
  });
  if (read === "unavailable") return status("Stellar RPC", "unavailable");
  if (read === "malformed" || !isRecord(read.body) || !isRecord(read.body.result)) return status("Stellar RPC", "unknown");
  const result = read.body.result;
  if (result.status !== "healthy") return status("Stellar RPC", "unavailable");
  const ledger = result.latestLedger;
  return status("Stellar RPC", now() - startedAt > SLOW_RESPONSE_MS ? "slow" : "working", typeof ledger === "number" && Number.isSafeInteger(ledger) ? { latestLedger: ledger } : {});
}

/** RPC reports no ledger time, so a working RPC that is well behind a working Horizon is shown as slow. */
export function compareWithHorizon(rpc: ServiceStatus, horizon: ServiceStatus): ServiceStatus {
  if (rpc.state !== "working" || horizon.state !== "working" || rpc.latestLedger === undefined || horizon.latestLedger === undefined) return rpc;
  return horizon.latestLedger - rpc.latestLedger > MAX_LEDGERS_BEHIND ? { ...rpc, state: "slow", label: label(rpc.service, "slow") } : rpc;
}

/** Wraps a reader so at most one request per service runs at a time; callers share the running one. */
export function singleFlight<T>(read: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  return () => {
    if (!running) running = read().finally(() => { running = null; });
    return running;
  };
}
