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
}

export interface AccountWatchOutcome {
  account: string;
  outcome: WatchOutcome;
}

const newer = (left: string, right: string) => BigInt(left) > BigInt(right);

/** One pass. The first pass establishes a baseline and never announces historical payments. */
export async function processOnce(deps: WatchDeps): Promise<WatchOutcome> {
  const position = await deps.store.loadPosition(deps.account);
  const firstPage = await deps.read();
  if (!firstPage.ok) return { delivered: 0, failed: 0, error: firstPage.error.message };

  if (position === null) {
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
      if (!result.ok) return { delivered: 0, failed: 0, error: result.error.message };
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
      return { delivered: 0, failed: 0, error: "Horizon paging did not advance; the saved position was not changed." };
    }
    cursor = page.nextCursor;
    if (pageIndex + 1 >= maxPages) {
      return { delivered: 0, failed: 0, error: "Catch-up reached the page limit; no messages were advanced. The next pass will continue safely." };
    }
  }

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

/** Plain HTTP is allowed only for a receiver on this machine. */
export function checkTargetUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return url.username === "" && url.password === "" && url.hash === "" &&
      (url.protocol === "https:" || (url.protocol === "http:" && local)) ? url : null;
  } catch {
    return null;
  }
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
