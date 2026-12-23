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

/** Supported preset color names for the checkout button's external stylesheet. */
export type CheckoutPayButtonColor = "blue" | "green" | "purple" | "neutral";

/** Visible labels used by the accessible checkout button. Values are rendered as text, never HTML. */
export interface CheckoutPayButtonText {
  /** Link label that opens the request in a new tab. */
  openRequest?: string;
  /** Live-region status before the visitor opens the request. */
  ready?: string;
  /** Live-region status after watching begins. */
  waiting?: string;
  /** Live-region status after an exact incoming match is observed. */
  possibleMatch?: string;
  /** Live-region status after the bounded watch expires. */
  expired?: string;
}

/** Bounded, read-only watcher settings accepted by the pay button. */
export interface CheckoutPayButtonWatchOptions {
  /** Only report payments at or after this time. Defaults to the watch start. */
  since?: Date;
  /** Hard stop, bounded to 1 second–15 minutes. Defaults to 5 minutes. */
  maxDurationMs?: number;
  /** Poll interval, bounded to 1–30 seconds. Defaults to 5 seconds. */
  pollIntervalMs?: number;
  /** Injected for deterministic fixtures; no live service is required by tests. */
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * Settings for `feyo-pay-button`. Invalid settings are shown as an accessible error and do not produce a link.
 * The request remains reusable and is not an invoice or proof of payment.
 */
export interface CheckoutPayButtonOptions {
  /** Complete HTTP(S) page URL which receives Feyo's existing request fragment. */
  pageUrl: string;
  /** Public Stellar Testnet G... or M... destination address. */
  destination: string;
  /** Exact decimal amount, with at most seven decimal places. */
  amount: string;
  /** Native XLM by default, or an exact code/issuer request asset. */
  asset?: TestnetPaymentRequest["asset"];
  /** Color preset; custom styles can instead be supplied by an external stylesheet. */
  color?: CheckoutPayButtonColor;
  /** Optional text overrides, rendered with `textContent`. */
  text?: CheckoutPayButtonText;
  /** Bounded read-only polling settings. */
  watch?: CheckoutPayButtonWatchOptions;
  /** Called for each exact incoming possible match. This is not settlement evidence. */
  onPossibleMatch?: (payment: IncomingPayment) => void;
  /** Called when configuration or the read-only watch reports an error. */
  onError?: (message: string) => void;
}

/** A configured `feyo-pay-button` element. */
export interface CheckoutPayButtonElement extends HTMLElement {
  /** Applies validated settings, replacing any previous configuration and watch. */
  configure(options: CheckoutPayButtonOptions): void;
}

const PAY_BUTTON_COLORS: readonly CheckoutPayButtonColor[] = ["blue", "green", "purple", "neutral"];
const DEFAULT_PAY_BUTTON_TEXT: Required<CheckoutPayButtonText> = {
  openRequest: "Open Testnet payment request",
  ready: "Ready to open the payment request.",
  waiting: "Waiting for a possible payment match.",
  possibleMatch: "Possible match found. Verify the exact payment on your server before fulfilling this order.",
  expired: "Payment watch expired. This does not prove that no payment was made.",
};

interface ValidatedPayButtonOptions {
  result: Extract<CreateCheckoutLinkResult, { ok: true }>;
  color: CheckoutPayButtonColor;
  text: Required<CheckoutPayButtonText>;
  watch: CheckoutPayButtonWatchOptions;
  onPossibleMatch?: (payment: IncomingPayment) => void;
  onError?: (message: string) => void;
}

function validatePayButtonOptions(value: unknown): ValidatedPayButtonOptions | string {
  if (typeof value !== "object" || value === null) {
    return "Configure the button with pageUrl, destination, and amount.";
  }
  const options = value as Partial<CheckoutPayButtonOptions>;
  if (typeof options.pageUrl !== "string" || typeof options.destination !== "string" || typeof options.amount !== "string") {
    return "Configure the button with a complete pageUrl, a public Testnet destination, and an exact amount.";
  }
  const color = options.color === undefined ? "blue" : options.color;
  if (typeof color !== "string" || !PAY_BUTTON_COLORS.includes(color as CheckoutPayButtonColor)) return "Color must be blue, green, purple, or neutral.";
  if (options.text !== undefined && (typeof options.text !== "object" || options.text === null || Array.isArray(options.text))) {
    return "Text settings must be an object containing plain-text labels.";
  }
  const text = { ...DEFAULT_PAY_BUTTON_TEXT };
  for (const [key, label] of Object.entries(options.text ?? {})) {
    if (!(key in DEFAULT_PAY_BUTTON_TEXT) || typeof label !== "string" || label.trim().length === 0 || label.length > 160) {
      return "Each text setting must be a recognized, non-empty label of at most 160 characters.";
    }
    text[key as keyof CheckoutPayButtonText] = label;
  }
  const watch = options.watch === undefined ? {} : options.watch;
  if (typeof watch !== "object" || watch === null || Array.isArray(watch)) return "Watch settings must be an object.";
  const duration = watch.maxDurationMs ?? 5 * 60_000;
  const interval = watch.pollIntervalMs ?? 5_000;
  if (!Number.isSafeInteger(duration) || duration < MIN_DURATION_MS || duration > MAX_DURATION_MS) {
    return "Watch duration must be between 1 second and 15 minutes.";
  }
  if (!Number.isSafeInteger(interval) || interval < MIN_POLL_MS || interval > MAX_POLL_MS) {
    return "Watch polling interval must be between 1 and 30 seconds.";
  }
  if (watch.since !== undefined && (!(watch.since instanceof Date) || !Number.isFinite(watch.since.getTime()))) {
    return "Watch start time must be a valid Date.";
  }
  if (watch.fetchImpl !== undefined && typeof watch.fetchImpl !== "function") return "Watch fetchImpl must be a function.";
  if (watch.now !== undefined && typeof watch.now !== "function") return "Watch now must be a function.";
  if (options.onPossibleMatch !== undefined && typeof options.onPossibleMatch !== "function") return "onPossibleMatch must be a function.";
  if (options.onError !== undefined && typeof options.onError !== "function") return "onError must be a function.";
  let result: CreateCheckoutLinkResult;
  try {
    result = createCheckoutLink(options.pageUrl, options.destination, options.amount, options.asset);
  } catch {
    return "The checkout request could not be validated. Check the destination, amount, and asset settings.";
  }
  if (!result.ok) return result.message;
  return {
    result,
    color: color as CheckoutPayButtonColor,
    text,
    watch: { ...watch, since: watch.since ? new Date(watch.since.getTime()) : undefined },
    onPossibleMatch: options.onPossibleMatch,
    onError: options.onError,
  };
}

/**
 * Registers the accessible, dependency-free Testnet pay button custom element.
 * Call `configure(options)` on the returned `feyo-pay-button` element after registration.
 */
export function registerCheckoutPayButtonElement(tagName = "feyo-pay-button"): void {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined" || customElements.get(tagName)) return;
  class CheckoutPayButton extends HTMLElement implements CheckoutPayButtonElement {
    private settings: ValidatedPayButtonOptions | null = null;
    private watchHandle: CheckoutWatchHandle | null = null;
    private state: "ready" | CheckoutWatchStatus = "ready";
    private errorText: string | null = null;

    connectedCallback(): void { this.render(); }

    disconnectedCallback(): void {
      this.watchHandle?.stop();
      this.watchHandle = null;
    }

    configure(options: CheckoutPayButtonOptions): void {
      this.watchHandle?.stop();
      this.watchHandle = null;
      const validated = validatePayButtonOptions(options);
      if (typeof validated === "string") {
        this.settings = null;
        this.errorText = validated;
        const onError = typeof options === "object" && options !== null
          ? (options as { onError?: (message: string) => void }).onError
          : undefined;
        try { if (typeof onError === "function") onError(validated); } catch { /* Consumer callbacks cannot alter component state. */ }
        this.render();
        return;
      }
      this.settings = validated;
      this.state = "ready";
      this.errorText = null;
      this.setAttribute("data-color", validated.color);
      this.render();
    }

    private render(): void {
      if (typeof document === "undefined") return;
      this.replaceChildren();
      const heading = document.createElement("p");
      heading.className = "feyo-pay-button__amount";
      if (this.settings) {
        const { request } = this.settings.result;
        const asset = isIssuedRequestAsset(request.asset) ? request.asset.code : "XLM";
        heading.textContent = `${request.amount} ${asset}`;
        const details: HTMLElement[] = [heading];
        if (isIssuedRequestAsset(request.asset)) {
          const issuer = document.createElement("p");
          issuer.className = "feyo-pay-button__issuer";
          issuer.textContent = `Asset issuer: ${request.asset.issuer}`;
          details.push(issuer);
        }
        const recipient = document.createElement("p");
        recipient.className = "feyo-pay-button__recipient";
        recipient.textContent = `Recipient: ${request.destination}`;
        details.push(recipient);
        this.append(...details);

        const link = document.createElement("a");
        link.className = "feyo-pay-button__link";
        link.href = this.settings.result.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = this.settings.text.openRequest;
        link.addEventListener("click", () => this.startWatch());
        this.append(link);
      }
      const status = document.createElement("p");
      status.className = "feyo-pay-button__status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.textContent = this.settings?.text[this.state === "ready" ? "ready" : this.state === "waiting" ? "waiting" : this.state === "possible_match_found" ? "possibleMatch" : "expired"] ?? "Checkout settings are invalid. Configure the button with the documented settings.";
      this.append(status);

      const caveat = document.createElement("p");
      caveat.className = "feyo-pay-button__caveat";
      caveat.textContent = "A possible match is not proof that this order was paid. Verify the exact transaction on your server before fulfilling an order.";
      this.append(caveat);

      if (this.errorText) {
        const error = document.createElement("p");
        error.className = "feyo-pay-button__error";
        error.setAttribute("role", "alert");
        error.textContent = this.errorText;
        this.append(error);
      } else if (!this.settings) {
        const error = document.createElement("p");
        error.className = "feyo-pay-button__error";
        error.setAttribute("role", "alert");
        error.textContent = "Checkout settings are invalid. Configure the button with the documented settings.";
        this.append(error);
      }
    }

    private startWatch(): void {
      if (!this.settings || this.watchHandle) return;
      this.errorText = null;
      const settings = this.settings;
      this.watchHandle = watchForPossiblePayments(settings.result.request, {
        ...settings.watch,
        onStatus: (status) => {
          this.state = status;
          if (status !== "waiting") this.watchHandle = null;
          this.render();
        },
        onPossibleMatch: (payment) => {
          try { settings.onPossibleMatch?.(payment); } catch { /* Consumer callbacks cannot alter watch state. */ }
        },
        onError: (message) => {
          this.errorText = message;
          this.render();
          try { settings.onError?.(message); } catch { /* Consumer callbacks cannot alter watch state. */ }
        },
      });
    }
  }
  customElements.define(tagName, CheckoutPayButton);
}
