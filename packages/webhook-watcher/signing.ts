import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * HMAC-SHA256 over `<timestamp>.<body>`. The timestamp is in the signed text, so a captured message
 * cannot be replayed later: the receiver refuses old timestamps. Receivers must also ignore a repeated
 * `operationId`, because a message may be delivered more than once.
 */

export const SIGNATURE_TOLERANCE_SECONDS = 300;

export function signPayload(secret: string, timestampSeconds: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestampSeconds}.${body}`).digest("hex");
}

export type SignatureCheck = { ok: true } | { ok: false; reason: "bad_signature" | "old_timestamp" | "bad_format" };

export function verifySignature(input: { secret: string; timestamp: string | undefined; signature: string | undefined; body: string; nowSeconds: number; toleranceSeconds?: number }): SignatureCheck {
  if (!input.timestamp || !/^[0-9]{1,12}$/.test(input.timestamp) || !input.signature?.startsWith("sha256=")) return { ok: false, reason: "bad_format" };
  const timestamp = Number(input.timestamp);
  if (Math.abs(input.nowSeconds - timestamp) > (input.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS)) return { ok: false, reason: "old_timestamp" };
  const given = Buffer.from(input.signature.slice("sha256=".length), "hex");
  const wanted = Buffer.from(signPayload(input.secret, timestamp, input.body), "hex");
  return given.length === wanted.length && timingSafeEqual(given, wanted) ? { ok: true } : { ok: false, reason: "bad_signature" };
}
