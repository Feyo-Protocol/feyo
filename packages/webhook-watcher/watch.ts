import { createServer, type Server } from "node:http";
import { STELLAR_TESTNET_HORIZON_URL } from "../../src/lib/stellar/network";
import { signPayload } from "./signing";
import type { IncomingPayment, IncomingPaymentPage, IncomingPaymentsError } from "../../src/lib/stellar/incoming-payments";
import type { WatcherStore } from "./store";

/** Watches one configured account and advances only after delivery or durable failure queueing. */
export interface WatchDeps {
  account: string;
  read(cursor?: string): Promise<{ ok: true; value: IncomingPaymentPage } | { ok: false; error: IncomingPaymentsError }>;
  store: WatcherStore;
  /** Delivers one payment; true only when the receiver accepted it. */
  send(payment: IncomingPayment): Promise<boolean>;
  /** Primarily for bounded deterministic tests; production catches up until its saved position. */
  maxPages?: number;
  /** Reports whether this pass could read the ledger, before any delivery starts. */
  onReadResult?: (ok: boolean, error?: string) => void;
}

export interface WatchOutcome {
  delivered: number;
  failed: number;
  error?: string;
}

export interface MultiAccountWatchDeps {
  accounts: string[];
  read(account: string, cursor?: string): Promise<{ ok: true; value: IncomingPaymentPage } | { ok: false; error: IncomingPaymentsError }>;
  store: WatcherStore;
  send(payment: IncomingPayment): Promise<boolean>;
  onReadResult?: (account: string, ok: boolean, error?: string) => void;
}

export interface AccountWatchOutcome {
  account: string;
  outcome: WatchOutcome;
}

const newer = (left: string, right: string) => BigInt(left) > BigInt(right);

/** One pass. The first pass establishes a baseline and never announces historical payments. */
export async function processOnce(deps: WatchDeps): Promise<WatchOutcome> {
  const position = await deps.store.loadPosition(deps.account);
  const readFailed = (error: string): WatchOutcome => {
    deps.onReadResult?.(false, error);
    return { delivered: 0, failed: 0, error };
  };
  const firstPage = await deps.read();
  if (!firstPage.ok) return readFailed(firstPage.error.message);

  if (position === null) {
    deps.onReadResult?.(true);
    let newest: string | null = null;
    for (const payment of firstPage.value.payments) {
      if (newest === null || newer(payment.operationId, newest)) newest = payment.operationId;
    }
    await deps.store.setPosition(deps.account, newest ?? "0");
    return { delivered: 0, failed: 0 };
  }

  const freshById = new Map<string, IncomingPayment>();
  let cursor = firstPage.value.nextCursor ?? undefined;
  let reachedKnown = false;
  const maxPages = deps.maxPages ?? Number.MAX_SAFE_INTEGER;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    let page: IncomingPaymentPage;
    if (pageIndex === 0) {
      page = firstPage.value;
    } else {
      if (cursor === undefined) break;
      const result = await deps.read(cursor);
      if (!result.ok) return readFailed(result.error.message);
      page = result.value;
    }
    for (const payment of page.payments) {
      if (!newer(payment.operationId, position)) {
        reachedKnown = true;
      } else {
        freshById.set(payment.operationId, payment);
      }
    }
    if (reachedKnown || page.nextCursor === null) {
      cursor = undefined;
      break;
    }
    if (pageIndex > 0 && page.nextCursor === cursor) {
      return readFailed("Horizon paging did not advance; the saved position was not changed.");
    }
    cursor = page.nextCursor;
    if (pageIndex + 1 >= maxPages) {
      return { delivered: 0, failed: 0, error: "Catch-up reached the page limit; no messages were advanced. The next pass will continue safely." };
    }
  }

  deps.onReadResult?.(true);

  const fresh = [...freshById.values()].sort((left, right) =>
    newer(left.operationId, right.operationId) ? 1 : newer(right.operationId, left.operationId) ? -1 : 0
  );
  let delivered = 0;
  let failed = 0;
  for (const payment of fresh) {
    let accepted = false;
    try {
      accepted = await deps.send(payment);
    } catch {
      accepted = false;
    }
    if (accepted) {
      await deps.store.markDelivered(deps.account, payment.operationId);
      delivered += 1;
    } else {
      await deps.store.recordFailedAndAdvance(deps.account, payment, RETRY_DELAYS_MS.length + 1);
      failed += 1;
    }
  }
  return { delivered, failed };
}

/** Runs accounts independently and continues after one account's read or state failure. */
export async function processAccounts(deps: MultiAccountWatchDeps): Promise<AccountWatchOutcome[]> {
  const outcomes: AccountWatchOutcome[] = [];
  for (const account of deps.accounts) {
    try {
      outcomes.push({
        account,
        outcome: await processOnce({
          account,
          read: (cursor) => deps.read(account, cursor),
          store: deps.store,
          send: deps.send,
          onReadResult: (ok, error) => deps.onReadResult?.(account, ok, error),
        }),
      });
    } catch (error) {
      outcomes.push({
        account,
        outcome: {
          delivered: 0,
          failed: 0,
          error: error instanceof Error ? error.message : "Watcher account processing failed.",
        },
      });
    }
  }
  return outcomes;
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
    if (url.username || url.password || url.hash) return null;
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

/** Retries the same operation ID with a fresh signature timestamp; callers queue exhaustion durably. */
export async function deliverWithRetry(payment: IncomingPayment, options: DeliveryOptions): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const body = buildMessage(payment);
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    const timestamp = (options.nowSeconds ?? (() => Math.floor(Date.now() / 1000)))();
    try {
      const response = await fetchImpl(options.url.toString(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Feyo-Timestamp": String(timestamp),
          "X-Feyo-Signature": `sha256=${signPayload(options.secret, timestamp, body)}`,
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return true;
    } catch {
      // Transport failures are retried; secrets and request bodies are never logged.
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
  deps: Omit<MultiAccountWatchDeps, "onReadResult">;
  health: WatcherHealthTracker;
  pollIntervalMs?: number;
  onOutcomes?: (outcomes: AccountWatchOutcome[]) => void;
}

export interface WatcherRunner {
  runPass(): Promise<AccountWatchOutcome[]>;
  start(): void;
  /** Stops future passes and waits for any in-flight pass to persist its position cleanly. */
  stop(): Promise<void>;
}

/**
 * Serialized watcher loop with graceful shutdown so in-flight deliveries never lose saved position.
 * Health covers every configured account: one readable account never hides another that is not.
 */
export function createWatcherRunner(options: WatcherRunnerOptions): WatcherRunner {
  const intervalMs = options.pollIntervalMs ?? 30_000;
  const failing = new Set<string>();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<AccountWatchOutcome[]> | null = null;

  const fail = (account: string, error: string) => {
    failing.add(account);
    options.health.recordReadFailure(error);
  };

  const pass = async (): Promise<AccountWatchOutcome[]> => {
    const outcomes = await processAccounts({
      ...options.deps,
      onReadResult: (account, ok, error) => {
        if (!ok) return fail(account, error ?? "Ledger read failed.");
        failing.delete(account);
        if (failing.size === 0) options.health.recordReadSuccess();
      },
    });
    // A state file error is reported in the outcome, not by the ledger read.
    for (const { account, outcome } of outcomes) {
      if (outcome.error && !failing.has(account)) fail(account, outcome.error);
    }
    options.onOutcomes?.(outcomes);
    return outcomes;
  };

  const runPass = (): Promise<AccountWatchOutcome[]> => {
    inFlight ??= pass().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const loop = async () => {
    timer = null;
    await runPass();
    if (!stopped) timer = setTimeout(() => void loop(), intervalMs);
  };

  return {
    runPass,
    start() {
      if (!stopped) void loop();
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (inFlight) await inFlight;
    },
  };
}
