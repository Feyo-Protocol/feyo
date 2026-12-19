import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Result } from "../../src/lib/result";
import type { IncomingPayment, IncomingPaymentPage, IncomingPaymentsError } from "../../src/lib/stellar/incoming-payments";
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
    if (!read.ok) return { delivered: 0, error: read.error.message };
    let reachedKnown = false;
    for (const payment of read.value.payments) {
      if (newest === null || newer(payment.operationId, newest)) newest = payment.operationId;
      if (position !== null && !newer(payment.operationId, position)) reachedKnown = true;
      else fresh.push(payment);
    }
    if (position === null || reachedKnown || read.value.nextCursor === null) break;
    cursor = read.value.nextCursor;
  }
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

/** Plain HTTP is allowed only for a receiver on this machine. */
export function checkTargetUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return url.protocol === "https:" || (url.protocol === "http:" && local) ? url : null;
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
