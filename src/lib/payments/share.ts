import {
  parseStellarDestination,
  type ParsedStellarDestination,
} from "../stellar/address";
import { parseReceiptFragment } from "./receipt-link";
import {
  parsePaymentRequestFragment,
  paymentRequestFragment,
  type TestnetPaymentRequest,
} from "./request";
import { parseSep7Link } from "./sep7";

export const CANONICAL_FEYO_ORIGIN = "https://feyo-silk.vercel.app";

const MAX_SHARED_TOTAL_LENGTH = 4096;
const DISALLOWED_CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const STELLAR_SECRET_PATTERN = /(?:^|[^A-Z2-7])S[A-Z2-7]{55}(?:$|[^A-Z2-7])/i;
const RECOVERY_PHRASE_WORD_COUNTS = new Set([12, 15, 18, 21, 24]);
const URL_TOKEN_PATTERN = /(?:https?:\/\/|web\+stellar:)\S+/gi;

export interface SharePayload {
  readonly title: string;
  readonly text?: string;
  readonly url?: string;
  readonly copyValue: string;
  readonly copyLabel?: string;
}

export interface ShareResult {
  readonly status: "shared" | "copied" | "cancelled" | "failed" | "refused";
  readonly message: string;
}

export interface ShareNavigatorLike {
  readonly share?: (data: ShareData) => Promise<void>;
  readonly canShare?: (data?: ShareData) => boolean;
  readonly clipboard?: {
    readonly writeText?: (text: string) => Promise<void>;
  };
}

export interface SharedInputFields {
  readonly title?: string | null;
  readonly text?: string | null;
  readonly url?: string | null;
}

export type ParsedReceiptClaim = NonNullable<ReturnType<typeof parseReceiptFragment>>;

export type SharedInputOutcome =
  | { readonly kind: "empty"; readonly message: string }
  | { readonly kind: "refused_secret"; readonly message: string }
  | { readonly kind: "invalid"; readonly message: string }
  | {
      readonly kind: "request";
      readonly source: "feyo" | "sep7";
      readonly request: TestnetPaymentRequest;
      readonly senderMessage?: string;
      readonly agentProposed?: boolean;
      readonly reviewHref: string;
    }
  | {
      readonly kind: "receipt";
      readonly claim: ParsedReceiptClaim;
      readonly verifyHref: string;
    }
  | {
      readonly kind: "address";
      readonly destination: ParsedStellarDestination;
      readonly payHref: string;
    };

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isWordListRecoveryPhrase(value: string): boolean {
  const cleaned = value
    .trim()
    .replace(/(?:^|[\s,;]+)\d{1,2}[.)]\s*/g, " ")
    .replace(/[,;]+/g, " ")
    .trim();
  if (!cleaned) return false;
  const words = cleaned.split(/\s+/);
  return (
    RECOVERY_PHRASE_WORD_COUNTS.has(words.length) &&
    words.every((word) => /^[a-z]{3,8}$/i.test(word))
  );
}

/**
 * Detects Stellar secret seeds (S...) and 12/15/18/21/24-word recovery phrases.
 * Used as a fail-closed guard so secret-like text is refused and never saved or shared.
 */
export function looksLikeSecretOrRecoveryPhrase(value: string): boolean {
  if (!value) return false;
  const variants = [value];
  const decoded = safeDecode(value);
  if (decoded !== value) variants.push(decoded);
  for (const candidate of variants) {
    if (STELLAR_SECRET_PATTERN.test(candidate)) return true;
    if (isWordListRecoveryPhrase(candidate)) return true;
    const lines = candidate
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.some((line) => isWordListRecoveryPhrase(line))) return true;
  }
  return false;
}

/**
 * Shares a public Testnet link or address through the Web Share API when supported,
 * and falls back to copying to the clipboard on desktop or unsupported browsers.
 */
export async function shareOrCopy(
  payload: SharePayload,
  navigatorLike?: ShareNavigatorLike,
): Promise<ShareResult> {
  const nav =
    navigatorLike ??
    (typeof navigator !== "undefined"
      ? (navigator as unknown as ShareNavigatorLike)
      : undefined);
  const label = payload.copyLabel ?? "Link";
  if (
    looksLikeSecretOrRecoveryPhrase(payload.title) ||
    (payload.text !== undefined && looksLikeSecretOrRecoveryPhrase(payload.text)) ||
    (payload.url !== undefined && looksLikeSecretOrRecoveryPhrase(payload.url)) ||
    looksLikeSecretOrRecoveryPhrase(payload.copyValue)
  ) {
    return {
      status: "refused",
      message: "Refused to share secret-like text. Never share a secret key or recovery phrase.",
    };
  }

  const shareData: ShareData = {
    title: payload.title,
    ...(payload.text !== undefined ? { text: payload.text } : {}),
    ...(payload.url !== undefined ? { url: payload.url } : {}),
  };

  if (typeof nav?.share === "function") {
    const allowed =
      typeof nav.canShare === "function" ? safeCanShare(nav.canShare, shareData) : true;
    if (allowed) {
      try {
        await nav.share(shareData);
        return { status: "shared", message: `${label} shared.` };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return { status: "cancelled", message: "Sharing cancelled." };
        }
        if (
          typeof error === "object" &&
          error !== null &&
          "name" in error &&
          (error as { name?: unknown }).name === "AbortError"
        ) {
          return { status: "cancelled", message: "Sharing cancelled." };
        }
        // Other errors (e.g. unsupported share target on desktop) fall back to copy below.
      }
    }
  }

  try {
    if (typeof nav?.clipboard?.writeText !== "function") {
      return {
        status: "failed",
        message: `Sharing and clipboard are unavailable here. Copy the ${label.toLowerCase()} manually.`,
      };
    }
    await nav.clipboard.writeText(payload.copyValue);
    return {
      status: "copied",
      message: `${label} copied. Sharing is not supported in this browser.`,
    };
  } catch {
    return {
      status: "failed",
      message: `Could not share or copy. Copy the ${label.toLowerCase()} manually.`,
    };
  }
}

function safeCanShare(canShare: (data?: ShareData) => boolean, data: ShareData): boolean {
  try {
    return canShare(data);
  } catch {
    return false;
  }
}

function parseLinkCandidate(
  raw: string,
  allowedOrigins: ReadonlySet<string>,
): SharedInputOutcome {
  if (raw.startsWith("web+stellar:")) {
    const parsed = parseSep7Link(raw);
    if (!parsed.ok) {
      return { kind: "invalid", message: parsed.message };
    }
    return {
      kind: "request",
      source: "sep7",
      request: parsed.request,
      ...(parsed.senderMessage ? { senderMessage: parsed.senderMessage } : {}),
      reviewHref: `/app/requests${paymentRequestFragment(parsed.request)}`,
    };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(raw);
  } catch {
    return {
      kind: "invalid",
      message: "This shared link is changed, incomplete, or invalid. Ask the sender for a new Testnet link.",
    };
  }

  if (
    parsedUrl.username ||
    parsedUrl.password ||
    !allowedOrigins.has(parsedUrl.origin)
  ) {
    return {
      kind: "invalid",
      message: "This link is not a recognized Feyo Testnet request or receipt link.",
    };
  }

  if (parsedUrl.pathname === "/app/requests") {
    if (parsedUrl.search !== "" && parsedUrl.search !== "?source=agent") {
      return {
        kind: "invalid",
        message: "This payment request link has unexpected parameters and cannot be opened.",
      };
    }
    const parsedRequest = parsePaymentRequestFragment(parsedUrl.hash);
    if (!parsedRequest.ok) {
      return {
        kind: "invalid",
        message: "This payment request link is changed, incomplete, or invalid. Ask the sender for a new Testnet link.",
      };
    }
    return {
      kind: "request",
      source: "feyo",
      request: parsedRequest.request,
      ...(parsedUrl.search === "?source=agent" ? { agentProposed: true } : {}),
      reviewHref: `/app/requests${parsedUrl.search}${paymentRequestFragment(parsedRequest.request)}`,
    };
  }

  if (parsedUrl.pathname === "/app/receipt") {
    if (parsedUrl.search !== "") {
      return {
        kind: "invalid",
        message: "This receipt link has unexpected parameters and cannot be opened.",
      };
    }
    const claim = parseReceiptFragment(parsedUrl.hash);
    if (!claim) {
      return {
        kind: "invalid",
        message: "This receipt link is changed, incomplete, or invalid. Ask the sender for the complete Testnet receipt link.",
      };
    }
    return {
      kind: "receipt",
      claim,
      verifyHref: `/app/receipt${parsedUrl.hash}`,
    };
  }

  return {
    kind: "invalid",
    message: "This Feyo link is not a payment request or receipt link.",
  };
}

function looksLikeLinkAttempt(value: string): boolean {
  return (
    /(?:https?:\/\/|web\+stellar:|\/\/)/i.test(value) ||
    value.includes("/app/requests") ||
    value.includes("/app/receipt") ||
    /(?:^|\s)#v=/i.test(value)
  );
}

/**
 * Parses untrusted input delivered through the PWA Share Target (`?title=&text=&url=`).
 * - Refuses secret keys and recovery phrases immediately.
 * - Uses existing strict parsers (`parsePaymentRequestFragment`, `parseReceiptFragment`,
 *   `parseSep7Link`, `parseStellarDestination`) and never repairs or downgrades broken links.
 */
export function parseSharedInput(
  input: SharedInputFields,
  currentOrigin?: string,
): SharedInputOutcome {
  const title = typeof input.title === "string" ? input.title : "";
  const text = typeof input.text === "string" ? input.text : "";
  const url = typeof input.url === "string" ? input.url : "";

  if (title.length + text.length + url.length > MAX_SHARED_TOTAL_LENGTH) {
    return {
      kind: "invalid",
      message: "Shared content is too long to inspect safely.",
    };
  }

  if (
    DISALLOWED_CONTROL_CHARS.test(title) ||
    DISALLOWED_CONTROL_CHARS.test(text) ||
    DISALLOWED_CONTROL_CHARS.test(url)
  ) {
    return {
      kind: "invalid",
      message: "Shared content contains unsupported control characters.",
    };
  }

  if (
    looksLikeSecretOrRecoveryPhrase(title) ||
    looksLikeSecretOrRecoveryPhrase(text) ||
    looksLikeSecretOrRecoveryPhrase(url)
  ) {
    return {
      kind: "refused_secret",
      message:
        "Refused: this looks like a Stellar secret key or recovery phrase. Feyo never asks for secrets and did not save this text.",
    };
  }

  const trimmedUrl = url.trim();
  const trimmedText = text.trim();
  const trimmedTitle = title.trim();

  if (!trimmedUrl && !trimmedText && !trimmedTitle) {
    return {
      kind: "empty",
      message:
        "Nothing was shared. Share a Feyo Testnet request link, receipt link, SEP-7 Testnet link, or Stellar public address into Feyo.",
    };
  }

  const allowedOrigins = new Set<string>([CANONICAL_FEYO_ORIGIN]);
  if (currentOrigin) {
    try {
      const parsedOrigin = new URL(currentOrigin);
      if (parsedOrigin.protocol === "https:" || parsedOrigin.protocol === "http:") {
        allowedOrigins.add(parsedOrigin.origin);
      }
    } catch {
      // Ignore invalid origin strings.
    }
  }

  if (trimmedUrl) {
    // Reject whitespace inside a URL parameter or conflicting second links in text.
    if (/\s/.test(trimmedUrl)) {
      return {
        kind: "invalid",
        message: "This shared link is malformed and cannot be opened.",
      };
    }
    const textUrls = trimmedText.match(URL_TOKEN_PATTERN) ?? [];
    const distinctTextUrls = new Set(textUrls);
    if (
      distinctTextUrls.size > 1 ||
      (distinctTextUrls.size === 1 && !distinctTextUrls.has(trimmedUrl))
    ) {
      return {
        kind: "invalid",
        message: "Conflicting links were shared together. Share one Feyo link at a time.",
      };
    }
    return parseLinkCandidate(trimmedUrl, allowedOrigins);
  }

  const primary = trimmedText || trimmedTitle;
  const embeddedUrls = primary.match(URL_TOKEN_PATTERN) ?? [];
  if (embeddedUrls.length > 0) {
    const distinct = [...new Set(embeddedUrls)];
    if (distinct.length > 1) {
      return {
        kind: "invalid",
        message: "Multiple links were shared. Share one Feyo link or Stellar address at a time.",
      };
    }
    return parseLinkCandidate(distinct[0], allowedOrigins);
  }

  if (looksLikeLinkAttempt(primary)) {
    return {
      kind: "invalid",
      message: "This shared link is changed, incomplete, or invalid. Ask the sender for a new Testnet link.",
    };
  }

  const destination = parseStellarDestination(primary);
  if (destination) {
    return {
      kind: "address",
      destination,
      payHref: `/app#to=${encodeURIComponent(destination.address)}`,
    };
  }

  return {
    kind: "invalid",
    message:
      "Unsupported shared content. Share a Feyo Testnet request link, receipt link, SEP-7 Testnet link, or Stellar public address.",
  };
}

/**
 * Parses `/app#to=<G-or-M-address>` passed explicitly from `/app/share` when the user chooses
 * "Start payment to this address". Strict single-field fragment; never triggers drafting or signing.
 */
export function parseSharedRecipientFragment(
  fragment: string,
): ParsedStellarDestination | null {
  if (!fragment.startsWith("#") || fragment.length > 128) return null;
  const body = fragment.slice(1);
  if (!body.startsWith("to=") || body.includes("&")) return null;
  const params = new URLSearchParams(body);
  if (params.size !== 1) return null;
  const raw = params.get("to") ?? "";
  if (looksLikeSecretOrRecoveryPhrase(raw)) return null;
  return parseStellarDestination(raw);
}
