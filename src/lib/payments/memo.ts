export type PaymentMemo = { type: "text"; value: string } | { type: "id"; value: string };
export const MAX_TEXT_MEMO_BYTES = 28;
export const MAX_MEMO_ID = (BigInt(1) << BigInt(64)) - BigInt(1);

/** Returns undefined for no memo, null for invalid input, or a canonical memo. */
export function parsePaymentMemo(value: unknown): PaymentMemo | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const memo = value as Record<string, unknown>;
  if (memo.type === "text" && typeof memo.value === "string" && Object.keys(memo).length === 2) {
    const bytes = new TextEncoder().encode(memo.value);
    if (bytes.length > MAX_TEXT_MEMO_BYTES) return null;
    try {
      if (new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== memo.value) return null;
    } catch { return null; }
    return { type: "text", value: memo.value };
  }
  if (memo.type === "id" && typeof memo.value === "string" && /^(?:0|[1-9]\d{0,19})$/.test(memo.value) && Object.keys(memo).length === 2) {
    const id = BigInt(memo.value);
    return id <= MAX_MEMO_ID ? { type: "id", value: memo.value } : null;
  }
  return null;
}
