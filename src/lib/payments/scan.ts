import { parsePaymentRequestFragment } from "./request";
import { parseReceiptFragment } from "./receipt-link";

export type ScanResult = { ok: true; href: string } | { ok: false; message: string };

/** No open redirects: accept only our origin, exact known routes and strict fragments. */
export function parseScannedFeyoLink(text: unknown, origin: string): ScanResult {
  const invalid = { ok: false as const, message: "Not a valid Feyo Testnet request or receipt QR link." };
  if (typeof text !== "string" || !text.startsWith(origin + "/") || text.length > 900 ||
      text.trim() !== text || /[\x00-\x1f]/.test(text)) return invalid;
  try {
    const url = new URL(text);
    if (url.origin !== origin || url.username || url.password || url.port !== new URL(origin).port) return invalid;
    if (url.pathname === "/app/requests") {
      if (url.search !== "" && url.search !== "?source=agent") return invalid;
      if (!parsePaymentRequestFragment(url.hash).ok) return invalid;
    } else if (url.pathname === "/app/receipt") {
      if (url.search !== "" || !parseReceiptFragment(url.hash)) return invalid;
    } else return invalid;
    return { ok: true, href: url.href };
  } catch {
    return invalid;
  }
}
