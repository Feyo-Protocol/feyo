import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { dirname } from "node:path";
import type { Result } from "../../src/lib/result";
import type { IncomingPayment, IncomingPaymentPage, IncomingPaymentsError } from "../../src/lib/stellar/incoming-payments";
import { STELLAR_TESTNET_HORIZON_URL } from "../../src/lib/stellar/network";
import { signPayload } from "./signing";

/**
 * Watches one account and reports each new incoming payment once, in order. A message says "incoming
 * payment seen", never "invoice paid". The saved position moves only after delivery succeeds.
 */

export interface PositionStore {
  load(): Promise<string | null>;
  save(operationId: string): Promise<void>;
}

/** Saves the last delivered operation id in a small JSON file, replaced atomically. */
export function fileStore(path: string): PositionStore {
  return {
    async load() {
      try {
        const data = JSON.parse(await readFile(path, "utf8")) as { lastOperationId?: unknown };
        return typeof data.lastOperationId === "string" && /^[0-9]{1,20}$/.test(data.lastOperationId) ? data.lastOperationId : null;
      } catch {
        return null;
      }
    },
    async save(operationId) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.tmp`, JSON.stringify({ lastOperationId: operationId }));
      await rename(`${path}.tmp`, path);
    },
  };
}

export interface WatchDeps {
  read(cursor?: string): Promise<Result<IncomingPaymentPage, IncomingPaymentsError>>;
  store: PositionStore;
  /** Delivers one payment; true only when the receiver accepted it. */
  send(payment: IncomingPayment): Promise<boolean>;
  maxPages?: number;
  /** Optional hook reporting whether reading the ledger succeeded on this pass. */
  onReadResult?: (ok: boolean, error?: string) => void;
}

export interface WatchOutcome {
  delivered: number;
  error?: string;
}

const newer = (a: string, b: string) => BigInt(a) > BigInt(b);

/** One pass. The first ever pass only records where "now" is, so old payments are not announced. */
export async function processOnce(deps: WatchDeps): Promise<WatchOutcome> {
  const position = await deps.store.load();
  const fresh: IncomingPayment[] = [];
  let cursor: string | undefined;
  let newest: string | null = null;
  for (let page = 0; page < (deps.maxPages ?? 20); page += 1) {
    const read = await deps.read(cursor);
    if (!read.ok) {
      deps.onReadResult?.(false, read.error.message);
      return { delivered: 0, error: read.error.message };
    }
    let reachedKnown = false;
    for (const payment of read.value.payments) {
      if (newest === null || newer(payment.operationId, newest)) newest = payment.operationId;
      if (position !== null && !newer(payment.operationId, position)) reachedKnown = true;
      else fresh.push(payment);
    }
    if (position === null || reachedKnown || read.value.nextCursor === null) break;
    cursor = read.value.nextCursor;
  }
  deps.onReadResult?.(true);
  if (position === null) {
    await deps.store.save(newest ?? "0");
    return { delivered: 0 };
  }
  let delivered = 0;
  for (const payment of fresh.sort((a, b) => (newer(a.operationId, b.operationId) ? 1 : -1))) {
    if (!(await deps.send(payment))) return { delivered, error: "The receiver did not accept the message. Will retry on the next pass." };
    await deps.store.save(payment.operationId);
    delivered += 1;
  }
  return { delivered };
}

export const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

const INTERNAL_SERVICE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * Plain HTTP is allowed only for localhost, or for explicitly opted-in single-label local container
 * service names (such as `example-receiver` inside Docker Compose).
 */
export function checkTargetUrl(value: string, allowedInternalHosts: readonly string[] = []): URL | null {
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    const allowedInternal =
      allowedInternalHosts.some((host) => INTERNAL_SERVICE_HOST.test(host) && host.toLowerCase() === url.hostname.toLowerCase());
    return url.protocol === "https:" || (url.protocol === "http:" && (local || allowedInternal)) ? url : null;
  } catch {
    return null;
  }
}

/**
 * Normal runtime stays strictly pinned to the fixed Stellar Testnet Horizon URL.
 * A fake Horizon URL is accepted ONLY when `FEYO_TEST_MODE=1` and the host is loopback or a
 * single-label internal test container name (for example `fake-horizon`).
 */
export function resolveRuntimeHorizonUrl(env: Record<string, string | undefined>): string {
  const custom = env.FEYO_TEST_HORIZON_URL?.trim();
  if (!custom) return STELLAR_TESTNET_HORIZON_URL;
  if (env.FEYO_TEST_MODE !== "1") {
    throw new Error("FEYO_TEST_HORIZON_URL is allowed only when FEYO_TEST_MODE=1.");
  }
  let parsed: URL;
  try {
    parsed = new URL(custom);
  } catch {
    throw new Error("FEYO_TEST_HORIZON_URL must be a valid HTTP or HTTPS URL.");
  }
  const localOrContainer =
    ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(parsed.hostname) ||
    INTERNAL_SERVICE_HOST.test(parsed.hostname);
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !localOrContainer || parsed.username || parsed.password) {
    throw new Error("FEYO_TEST_HORIZON_URL must point to localhost or a local test container hostname.");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function buildMessage(payment: IncomingPayment): string {
  return JSON.stringify({
    event: "incoming_payment_seen",
    network: "testnet",
    operationId: payment.operationId,
    transactionHash: payment.transactionHash,
    from: payment.from,
    to: payment.to,
    amount: payment.amount,
    asset: payment.asset,
    createdAt: payment.createdAt,
  });
}

export interface DeliveryOptions {
  url: URL;
  secret: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  nowSeconds?: () => number;
}

/** Sends one signed message, retrying with growing delays up to a limit. The secret is never logged. */
export async function deliverWithRetry(payment: IncomingPayment, options: DeliveryOptions): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const body = buildMessage(payment);
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    const timestamp = (options.nowSeconds ?? (() => Math.floor(Date.now() / 1000)))();
    try {
      const response = await fetchImpl(options.url.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Feyo-Timestamp": String(timestamp), "X-Feyo-Signature": `sha256=${signPayload(options.secret, timestamp, body)}` },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return true;
    } catch {
      // Treated like any failed attempt.
    }
    if (attempt < RETRY_DELAYS_MS.length) await sleep(RETRY_DELAYS_MS[attempt]);
  }
  return false;
}

export interface WatcherHealthSnapshot {
  healthy: boolean;
  status: "ok" | "unhealthy";
  network: "testnet";
  lastLedgerReadAt: string | null;
  ageMs: number | null;
  consecutiveReadFailures: number;
  reason?: string;
}

export interface WatcherHealthTracker {
  recordReadSuccess(atMs?: number): void;
  recordReadFailure(reason: string): void;
  snapshot(nowMs?: number): WatcherHealthSnapshot;
}

/**
 * Tracks ledger-read freshness for container health checks. Health fails when the watcher has
 * never completed a ledger read, when the latest read failed, or when the last successful read is
 * older than `maxStaleMs`.
 */
export function createWatcherHealthTracker(options: { maxStaleMs?: number; now?: () => number } = {}): WatcherHealthTracker {
  const maxStaleMs = options.maxStaleMs ?? 90_000;
  const now = options.now ?? Date.now;
  let lastReadMs: number | null = null;
  let consecutiveReadFailures = 0;
  let lastError: string | null = null;

  return {
    recordReadSuccess(atMs = now()) {
      lastReadMs = atMs;
      consecutiveReadFailures = 0;
      lastError = null;
    },
    recordReadFailure(reason: string) {
      consecutiveReadFailures += 1;
      lastError = reason;
    },
    snapshot(nowMs = now()) {
      const ageMs = lastReadMs === null ? null : Math.max(0, nowMs - lastReadMs);
      const lastLedgerReadAt = lastReadMs === null ? null : new Date(lastReadMs).toISOString();
      if (lastReadMs === null) {
        return {
          healthy: false,
          status: "unhealthy",
          network: "testnet",
          lastLedgerReadAt,
          ageMs,
          consecutiveReadFailures,
          reason: lastError ?? "No successful Testnet ledger read recorded yet.",
        };
      }
      if (consecutiveReadFailures > 0) {
        return {
          healthy: false,
          status: "unhealthy",
          network: "testnet",
          lastLedgerReadAt,
          ageMs,
          consecutiveReadFailures,
          reason: lastError ?? "Recent Testnet ledger read failed.",
        };
      }
      if (ageMs !== null && ageMs > maxStaleMs) {
        return {
          healthy: false,
          status: "unhealthy",
          network: "testnet",
          lastLedgerReadAt,
          ageMs,
          consecutiveReadFailures,
          reason: `Last successful ledger read was ${ageMs}ms ago (limit ${maxStaleMs}ms).`,
        };
      }
      return {
        healthy: true,
        status: "ok",
        network: "testnet",
        lastLedgerReadAt,
        ageMs,
        consecutiveReadFailures,
      };
    },
  };
}

/** Lightweight HTTP health endpoint (`GET /health`) exposing only ledger-read health, never secrets. */
export function createWatcherHealthServer(tracker: WatcherHealthTracker): Server {
  return createServer((request, response) => {
    const path = (request.url ?? "").split("?")[0];
    if (path !== "/health") {
      const body = JSON.stringify({ error: "not_found" });
      response.writeHead(404, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
      response.end(body);
      return;
    }
    if (request.method !== "GET") {
      const body = JSON.stringify({ error: "method_not_allowed" });
      response.writeHead(405, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store", Allow: "GET" });
      response.end(body);
      return;
    }
    const snap = tracker.snapshot();
    const body = JSON.stringify(snap);
    response.writeHead(snap.healthy ? 200 : 503, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
    });
    response.end(body);
  });
}

export interface WatcherRunnerOptions {
  deps: Omit<WatchDeps, "onReadResult">;
  health: WatcherHealthTracker;
  pollIntervalMs?: number;
  onOutcome?: (outcome: WatchOutcome) => void;
}

export interface WatcherRunner {
  runPass(): Promise<WatchOutcome>;
  start(): void;
  /** Stops future passes and waits for any in-flight pass to persist its position cleanly. */
  stop(): Promise<void>;
}

/** Serialized watcher loop with graceful shutdown so in-flight deliveries never lose saved position. */
export function createWatcherRunner(options: WatcherRunnerOptions): WatcherRunner {
  const intervalMs = options.pollIntervalMs ?? 30_000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<WatchOutcome> | null = null;

  const runPass = async (): Promise<WatchOutcome> => {
    if (inFlight) return inFlight;
    const task = processOnce({
      ...options.deps,
      onReadResult: (ok, error) => {
        if (ok) options.health.recordReadSuccess();
        else options.health.recordReadFailure(error ?? "Ledger read failed.");
      },
    })
      .catch((err: unknown): WatchOutcome => {
        const message = err instanceof Error ? err.message : "Unexpected watcher failure.";
        options.health.recordReadFailure(message);
        return { delivered: 0, error: message };
      })
      .finally(() => {
        inFlight = null;
      });
    inFlight = task;
    const outcome = await task;
    options.onOutcome?.(outcome);
    return outcome;
  };

  const scheduleNext = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      timer = null;
      if (stopped) return;
      await runPass();
      scheduleNext();
    }, intervalMs);
  };

  return {
    runPass,
    start() {
      if (stopped) return;
      void runPass().then(() => scheduleNext());
    },
    async stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (inFlight) {
        await inFlight;
      }
    },
  };
}
