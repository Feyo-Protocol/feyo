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
  /** Most pages read in one check when many payments arrived since the last one. */
  maxCatchUpPages?: number;
}

export interface PaymentWatcher {
  start(): void;
  stop(): void;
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
  let failures = 0;
  let generation = 0;
  let handle: unknown;

  const setState = (next: WatcherState) => {
    if (state === next) return;
    state = next;
    options.onStateChange?.(next);
  };

  /** Reads newest-first pages until one contains an already seen payment. */
  async function collect(): Promise<Result<IncomingPayment[], IncomingPaymentsError>> {
    const fresh = new Map<string, IncomingPayment>();
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page += 1) {
      const read = await options.read(cursor);
      if (!read.ok) return read;
      let sawKnown = false;
      for (const payment of read.value.payments) {
        if (seen.has(payment.operationId)) sawKnown = true;
        else fresh.set(payment.operationId, payment);
      }
      if (!baselined || sawKnown || read.value.nextCursor === null || read.value.payments.length === 0) break;
      cursor = read.value.nextCursor;
    }
    return { ok: true, value: [...fresh.values()] };
  }

  async function check(mine: number) {
    const result = await collect();
    if (mine !== generation) return; // stopped or restarted while the read was running
    let next = interval;
    if (!result.ok) {
      failures += result.error.code === "rate_limited" ? 2 : 1;
      next = Math.min(maxInterval, interval * 2 ** failures);
    } else {
      failures = 0;
      const payments = result.value;
      for (const payment of payments) seen.add(payment.operationId);
      if (baselined && payments.length > 0) options.onNewPayments(payments.reverse());
      baselined = true;
    }
    handle = schedule(() => void check(mine), next);
  }

  return {
    start() {
      if (state !== "stopped") return;
      generation += 1;
      baselined = false;
      failures = 0;
      seen.clear();
      setState("slow");
      void check(generation);
    },
    stop() {
      generation += 1;
      if (handle !== undefined) cancel(handle);
      handle = undefined;
      setState("stopped");
    },
    get state() {
      return state;
    },
  };
}
