import {
  createTestnetPaymentRequest,
  isIssuedRequestAsset,
  paymentRequestFragment,
  type TestnetPaymentRequest,
} from "../../src/lib/payments/request";
import {
  fetchIncomingPayments,
  matchesAmountAndAsset,
  type IncomingAsset,
  type IncomingPayment,
} from "../../src/lib/stellar/incoming-payments";
import { parseStellarDestination } from "../../src/lib/stellar/address";

export type { RequestIssuedAsset, TestnetPaymentRequest } from "../../src/lib/payments/request";
export type { IncomingAsset, IncomingPayment } from "../../src/lib/stellar/incoming-payments";

/**
 * The state of a payment watch. No status proves that an order was paid.
 *
 * @status waiting Proves: the watch started and has not reported a match. Does not prove: that no payment was made.
 * @status possible_match_found Proves: Horizon listed a successful incoming payment to this destination with the exact amount and asset. Does not prove: that it belongs to this order, because request links carry no unique reference. Verify the exact transaction before fulfilling an order.
 * @status expired Proves: the watch reached its time limit or its settings were refused. Does not prove: that no payment was or will be made.
 */
export type CheckoutWatchStatus = "waiting" | "possible_match_found" | "expired";

/** Either the request and its link, or a message saying what to correct. A link is not a payment. */
export type CreateCheckoutLinkResult = {
  ok: true;
  request: TestnetPaymentRequest;
  url: string;
} | {
  ok: false;
  message: string;
}

/**
 * Creates a reusable Testnet request URL using Feyo's existing request format.
 * It is not an authenticated order, invoice, or payment receipt.
 */
export function createCheckoutLink(
  pageUrl: string,
  destination: string,
  amount: string,
  asset: TestnetPaymentRequest["asset"] = "XLM",
): CreateCheckoutLinkResult {
  let base: URL;
  try {
    base = new URL(pageUrl);
  } catch {
    return { ok: false, message: "Provide a complete HTTP or HTTPS checkout page URL." };
  }
  if ((base.protocol !== "https:" && base.protocol !== "http:") || base.username || base.password) {
    return { ok: false, message: "Checkout links require an HTTP or HTTPS page URL without credentials." };
  }
  const created = createTestnetPaymentRequest(destination, amount, asset);
  if (!created.ok) return created;
  base.hash = paymentRequestFragment(created.request);
  return { ok: true, request: created.request, url: base.toString() };
}

/** Settings and callbacks for `watchForPossiblePayments`. Errors thrown by callbacks are ignored. */
export interface CheckoutWatchOptions {
  /** Only report payments at or after this time. Defaults to the watch start. */
  since?: Date;
  /** Hard stop, bounded to 1 second–15 minutes. Defaults to 5 minutes. */
  maxDurationMs?: number;
  /** Poll interval, bounded to 1–30 seconds. Defaults to 5 seconds. */
  pollIntervalMs?: number;
  /** Injected for deterministic fixtures; no live service is required by tests. */
  fetchImpl?: typeof fetch;
  now?: () => number;
  onStatus?: (status: CheckoutWatchStatus) => void;
  onPossibleMatch?: (payment: IncomingPayment) => void;
  onError?: (message: string) => void;
}

/** Controls a running watch. */
export interface CheckoutWatchHandle {
  /** Stops the read-only watcher. It never signs or submits a transaction. */
  stop(): void;
  /** Resolves when the fixed time limit expires or the watcher is stopped. */
  done: Promise<"expired" | "stopped">;
}

const MAX_PAGES_PER_SCAN = 5;
const MAX_RECORDS_PER_PAGE = 200;
const MIN_DURATION_MS = 1_000;
const MAX_DURATION_MS = 15 * 60_000;
const MIN_POLL_MS = 1_000;
const MAX_POLL_MS = 30_000;

function requestAsset(request: TestnetPaymentRequest): IncomingAsset {
  return isIssuedRequestAsset(request.asset)
    ? { type: "issued", code: request.asset.code, issuer: request.asset.issuer }
    : { type: "native", code: "XLM" };
}

function report(callback: (() => void) | undefined): void {
  try { callback?.(); } catch { /* User callbacks cannot change watcher safety or lifetime. */ }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

/**
 * Watches read-only incoming Testnet records for possible matches. Because
 * request links have no unique reference, a match only means that a payment
 * with this exact amount and asset arrived at the requested G/M destination.
 */
export function watchForPossiblePayments(
  request: TestnetPaymentRequest,
  options: CheckoutWatchOptions = {},
): CheckoutWatchHandle {
  const destination = parseStellarDestination(request.destination);
  const validated = destination && createTestnetPaymentRequest(request.destination, request.amount, request.asset);
  const duration = options.maxDurationMs ?? 5 * 60_000;
  const interval = options.pollIntervalMs ?? 5_000;
  const controller = new AbortController();
  const seen = new Set<string>();
  const startedAt = options.since?.getTime() ?? (options.now ?? Date.now)();
  const now = options.now ?? Date.now;
  let settled = false;
  let finish!: (result: "expired" | "stopped") => void;
  const done = new Promise<"expired" | "stopped">((resolve) => { finish = resolve; });
  const end = (reason: "expired" | "stopped") => {
    if (settled) return;
    settled = true;
    clearTimeout(expiryTimer);
    controller.abort();
    if (typeof window !== "undefined") window.removeEventListener("pagehide", onPageHide);
    finish(reason);
    if (reason === "expired") report(() => options.onStatus?.("expired"));
  };
  const onPageHide = () => end("stopped");

  if (request.network !== "testnet" || !validated?.ok || !destination || !Number.isSafeInteger(duration) || duration < MIN_DURATION_MS || duration > MAX_DURATION_MS ||
    !Number.isSafeInteger(interval) || interval < MIN_POLL_MS || interval > MAX_POLL_MS || !Number.isFinite(startedAt)) {
    settled = true;
    report(() => options.onError?.("The payment request or bounded watch settings are invalid."));
    report(() => options.onStatus?.("expired"));
    finish("expired");
    return { stop: () => undefined, done };
  }

  const snapshot = validated.request;
  const deadline = now() + duration;
  // Independent of provider promises, response bodies, injected clocks and polling backoff.
  const expiryTimer = setTimeout(() => end("expired"), duration);
  let rateLimitDelay = interval;
  report(() => options.onStatus?.("waiting"));
  if (typeof window !== "undefined") window.addEventListener("pagehide", onPageHide, { once: true });

  const work = async () => {
    let found = false;
    while (!controller.signal.aborted && now() < deadline) {
      let cursor: string | undefined;
      let exhausted = false;
      for (let pageNumber = 0; pageNumber < MAX_PAGES_PER_SCAN && !controller.signal.aborted; pageNumber += 1) {
        const result = await fetchIncomingPayments(destination.baseAddress, {
          cursor,
          limit: MAX_RECORDS_PER_PAGE,
          signal: controller.signal,
          fetchImpl: options.fetchImpl,
        });
        if (controller.signal.aborted) return;
        if (!result.ok) {
          if (result.error.code === "rate_limited") {
            rateLimitDelay = Math.min(Math.max(interval, rateLimitDelay * 2), 60_000);
          } else {
            report(() => options.onError?.(result.error.message));
          }
          exhausted = true;
          break;
        }
        rateLimitDelay = interval;
        for (const payment of result.value.payments) {
          if (Date.parse(payment.createdAt) < startedAt) {
            exhausted = true;
            break;
          }
          if (payment.to !== snapshot.destination || !matchesAmountAndAsset(payment, { asset: requestAsset(snapshot), amount: snapshot.amount })) continue;
          if (seen.has(payment.operationId)) continue;
          seen.add(payment.operationId);
          found = true;
          report(() => options.onPossibleMatch?.(payment));
        }
        if (exhausted || !result.value.nextCursor) break;
        cursor = result.value.nextCursor;
        if (pageNumber === MAX_PAGES_PER_SCAN - 1) report(() => options.onError?.("This scan reached its 1000-record history limit; possible matches may be incomplete."));
      }
      if (found) report(() => options.onStatus?.("possible_match_found"));
      found = false;
      if (now() >= deadline) break;
      await wait(Math.min(rateLimitDelay, Math.max(0, deadline - now())), controller.signal);
    }
    if (!controller.signal.aborted) end("expired");
  };
  void work().catch((error: unknown) => {
    report(() => options.onError?.(error instanceof Error ? error.message : "Incoming payment watch failed."));
    end("stopped");
  });

  return { stop: () => end("stopped"), done };
}

/** The request shown by the status element, and the link that opens it. */
export interface CheckoutStatusDetails {
  request: TestnetPaymentRequest;
  requestUrl: string;
}

/** Registers a small dependency-free custom element for a checkout status. */
export function registerCheckoutStatusElement(tagName = "feyo-checkout-status"): void {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined" || customElements.get(tagName)) return;
  class CheckoutStatusElement extends HTMLElement {
    private details: CheckoutStatusDetails | null = null;
    private status: CheckoutWatchStatus = "waiting";

    configure(details: CheckoutStatusDetails): void {
      try {
        const url = new URL(details.requestUrl);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
      } catch { return; }
      this.details = details;
      this.render();
    }

    setStatus(status: CheckoutWatchStatus): void {
      this.status = status;
      this.render();
    }

    private render(): void {
      if (!this.details) return;
      const { request, requestUrl } = this.details;
      const asset = isIssuedRequestAsset(request.asset) ? request.asset.code : "XLM";
      const parsed = parseStellarDestination(request.destination);
      const statusText = this.status === "waiting" ? "Waiting for a possible payment match" : this.status === "possible_match_found" ? "Possible match found — check the public ledger" : "Payment watch expired";
      this.replaceChildren();
      const title = document.createElement("h2");
      title.textContent = "Testnet checkout request";
      const amount = document.createElement("p");
      amount.textContent = `${request.amount} ${asset}`;
      const recipient = document.createElement("p");
      recipient.textContent = parsed?.muxedId === undefined ? `Recipient: ${request.destination}` : `Muxed recipient: ${request.destination} · base account ${parsed.baseAddress} · ID ${parsed.muxedId}`;
      const link = document.createElement("a");
      link.href = requestUrl;
      link.textContent = "Open payment request";
      const state = document.createElement("p");
      state.setAttribute("role", "status");
      state.textContent = statusText;
      const caveat = document.createElement("p");
      caveat.textContent = "A matching amount and asset is only a possible match, not proof that this order was paid. This browser-only kit does not hold keys or sign transactions.";
      this.append(title, amount, recipient, link, state, caveat);
    }
  }
  customElements.define(tagName, CheckoutStatusElement);
}
