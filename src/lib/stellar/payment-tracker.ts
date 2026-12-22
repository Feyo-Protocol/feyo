import {
  reconcileTestnetPaymentAttempt,
  type AttemptOutcome,
  type StoredTestnetPaymentAttempt,
} from "./payment-attempt";

/**
 * Read-only progress for a submitted Testnet payment attempt.
 *
 * A tracker never builds, signs, submits or resends a transaction. It only
 * repeats the existing exact-hash reconciliation with bounded, increasing
 * delays. A Horizon rejection reported by the original POST is diagnostic
 * context: it cannot mark a payment failed, clear a saved attempt or allow a
 * replacement transaction.
 */

export const DEFAULT_TRACK_MAX_CHECKS = 8;
const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

/** Increasing backoff: 1s, 2s, 4s, 8s, 16s, then 30s. */
export function defaultTrackerDelay(checkIndex: number): number {
  if (!Number.isSafeInteger(checkIndex) || checkIndex < 0) return BASE_DELAY_MS;
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(checkIndex, 8));
}

export interface TrackerProgress {
  /** Checks completed so far, including the one that produced `outcome`. */
  checks: number;
  maxChecks: number;
  /** Latest exact-hash outcome. Never promotes a rejection to a final result. */
  outcome: AttemptOutcome;
  /** Milliseconds until the next read, or null when no further read is planned. */
  nextCheckInMs: number | null;
  /** True while a rate-limited Horizon response is being waited out. */
  rateLimited: boolean;
}

export type TrackAttemptResult =
  | { status: "final"; outcome: AttemptOutcome; checks: number }
  | { status: "limit"; outcome: AttemptOutcome; checks: number }
  | { status: "cancelled"; outcome: AttemptOutcome | null; checks: number }
  | { status: "invalid"; message: string; checks: 0 };

export interface TrackAttemptOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
  /** Deterministic timer seam for unit tests with a controlled clock. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Delay before check `index` (zero based). Defaults to increasing backoff. */
  delayMs?: (index: number) => number;
  /** Maximum number of exact-hash reads. Defaults to 8, bounded to 1-50. */
  maxChecks?: number;
  onProgress?: (progress: TrackerProgress) => void;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

/**
 * Follows one saved attempt until the ledger answers, the attempt expires by
 * the existing two-step check, the caller cancels, or the check limit is hit.
 * Rejection codes from the original POST stay attached as `rejectionReason` on
 * pending outcomes and never change the outcome status.
 */
export async function trackTestnetPaymentAttempt(
  attempt: StoredTestnetPaymentAttempt,
  options: TrackAttemptOptions = {}
): Promise<TrackAttemptResult> {
  const maxChecks = options.maxChecks ?? DEFAULT_TRACK_MAX_CHECKS;
  if (!Number.isSafeInteger(maxChecks) || maxChecks < 1 || maxChecks > 50) {
    return { status: "invalid", message: "Tracker check limit must be an integer from 1 to 50.", checks: 0 };
  }
  if (options.signal?.aborted) return { status: "cancelled", outcome: null, checks: 0 };

  const delayFor = options.delayMs ?? defaultTrackerDelay;
  const sleep = options.sleep ?? defaultSleep;
  let stopped = false;
  let checks = 0;
  let latest: AttemptOutcome | null = null;
  const onAbort = () => { stopped = true; };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const publish = (nextCheckInMs: number | null, rateLimited: boolean): void => {
    if (stopped || latest === null || typeof options.onProgress !== "function") return;
    options.onProgress({ checks, maxChecks, outcome: latest, nextCheckInMs, rateLimited });
  };

  try {
    for (let index = 0; index < maxChecks; index += 1) {
      if (stopped || options.signal?.aborted) break;

      // Reconciliation validates the stored envelope again on every check and
      // performs a read-only exact-hash lookup. It never broadcasts.
      const outcome = await reconcileTestnetPaymentAttempt(attempt, {
        fetchImpl: options.fetchImpl,
        signal: options.signal,
        now: options.now,
      });

      // A late resolution after cancellation/unmount is discarded.
      if (stopped || options.signal?.aborted) break;
      latest = outcome;
      checks += 1;

      if (outcome.status !== "pending") {
        publish(null, false);
        return { status: "final", outcome, checks };
      }

      if (index === maxChecks - 1) {
        publish(null, false);
        return { status: "limit", outcome, checks };
      }

      const rateLimited = outcome.httpStatus === 429;
      const planned = delayFor(index);
      const delay = rateLimited ? Math.max(planned, MAX_DELAY_MS) : planned;
      publish(delay, rateLimited);
      await sleep(delay, options.signal);
    }

    return { status: "cancelled", outcome: latest, checks };
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}
