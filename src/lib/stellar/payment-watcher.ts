import type { Result } from "../result";
import type { IncomingPayment, IncomingPaymentPage, IncomingPaymentsError } from "./incoming-payments";

/**
 * Slow polling watcher for new incoming Testnet payments.
 *
 * It only reports that a new payment row appeared. It is not a receipt: callers must say "new
 * Testnet payment received", never "invoice paid" or "verified". Each payment is announced once,
 * by Horizon operation ID, and payments that existed before watching began are never announced.
 */

export type WatcherState = "slow" | "stopped";

export interface PaymentWatcherOptions {
  /** Reads one page of payments, newest first; `cursor` continues with older records. */
  read: (cursor?: string) => Promise<Result<IncomingPaymentPage, IncomingPaymentsError>>;
  /** Called with newly seen payments, oldest first. */
  onNewPayments: (payments: IncomingPayment[]) => void;
  onStateChange?: (state: WatcherState) => void;
  /** Injectable timers so tests can control the clock. */
  schedule?: (callback: () => void, delayMs: number) => unknown;
  cancel?: (handle: unknown) => void;
  intervalMs?: number;
  maxIntervalMs?: number;
  initialCheckpoint?: string;
  onCheckpoint?: (id: string) => void;
  /** Most pages read in one check when many payments arrived since the last one. */
  maxCatchUpPages?: number;
}

export interface PaymentWatcher {
  start(): void;
  stop(): void;
  refresh(): void;
  readonly state: WatcherState;
}

const DEFAULT_INTERVAL_MS = 30_000;
const DEFAULT_MAX_INTERVAL_MS = 300_000;
const DEFAULT_CATCH_UP_PAGES = 5;

export function createPaymentWatcher(options: PaymentWatcherOptions): PaymentWatcher {
  const schedule = options.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  const cancel = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const interval = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const maxInterval = options.maxIntervalMs ?? DEFAULT_MAX_INTERVAL_MS;
  const maxPages = options.maxCatchUpPages ?? DEFAULT_CATCH_UP_PAGES;

  const seen = new Set<string>();
  let state: WatcherState = "stopped";
  let baselined = false;
  let running = false;
  let queued = false;
  let catchUpCursor: string | undefined;
  const buffered = new Map<string, IncomingPayment>();
  let checkpoint: string | undefined;
  let failures = 0;
  let generation = 0;
  let handle: unknown;

  const setState = (next: WatcherState) => {
    if (state === next) return;
    state = next;
    options.onStateChange?.(next);
  };

  /** A partial catch-up is retained across checks; never commit its newest row before older pages. */
  async function collect(mine: number): Promise<Result<IncomingPayment[] | null, IncomingPaymentsError>> {
    let cursor = catchUpCursor;
    for (let page = 0; page < maxPages; page += 1) {
      const read = await options.read(cursor);
      if (mine !== generation) return { ok: true, value: null };
      if (!read.ok) return read;
      let sawKnown = false;
      for (const payment of read.value.payments) {
        if (seen.has(payment.operationId) || (checkpoint !== undefined && BigInt(payment.operationId) <= BigInt(checkpoint))) sawKnown = true;
        else buffered.set(payment.operationId, payment);
      }
      if (!baselined || sawKnown || read.value.nextCursor === null) {
        catchUpCursor = undefined;
        const result = [...buffered.values()].sort((a, b) => BigInt(a.operationId) < BigInt(b.operationId) ? -1 : 1);
        buffered.clear();
        return { ok: true, value: result };
      }
      if (cursor === read.value.nextCursor) return { ok: false, error: { code: "malformed_response", message: "Paging did not advance." } };
      cursor = read.value.nextCursor;
      catchUpCursor = cursor;
    }
    return { ok: true, value: null };
  }

  async function check(mine: number) {
    if (running) { queued = true; return; }
    running = true;
    let next = interval;
    try {
      const result = await collect(mine);
      if (mine !== generation) return;
      if (!result.ok) {
        failures += result.error.code === "rate_limited" ? 2 : 1;
        next = Math.min(maxInterval, interval * 2 ** failures);
      } else if (result.value !== null) {
        failures = 0;
        const payments = result.value;
        for (const payment of payments) seen.add(payment.operationId);
        if (seen.size > 2000) seen.clear();
        if (payments.length) {
          checkpoint = payments[payments.length - 1].operationId;
          options.onCheckpoint?.(checkpoint);
        }
        if (baselined && payments.length > 0) options.onNewPayments(payments);
        baselined = true;
      }
    } catch {
      failures += 1;
      next = Math.min(maxInterval, interval * 2 ** failures);
    } finally {
      running = false;
      if (state !== "stopped") {
        const current = generation;
        handle = schedule(() => void check(current), mine !== current || queued ? 0 : next);
        queued = false;
      }
    }
  }

  return {
    start() {
      if (state !== "stopped") return;
      generation += 1;
      checkpoint = options.initialCheckpoint;
      baselined = checkpoint !== undefined;
      failures = 0;
      seen.clear();
      buffered.clear(); catchUpCursor = undefined;
      setState("slow");
      void check(generation);
    },
    stop() {
      generation += 1;
      if (handle !== undefined) cancel(handle);
      handle = undefined;
      setState("stopped");
    },
    refresh() {
      if (state === "stopped") return;
      if (running) { queued = true; return; }
      if (handle !== undefined) cancel(handle);
      void check(generation);
    },
    get state() {
      return state;
    },
  };
}
