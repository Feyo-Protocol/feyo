import { createTestnetPaymentRequest, paymentRequestFragment } from "./request";
import { MAX_STROOPS, parsePaymentAmount } from "./money";

export type InvoiceItem = { description: string; quantity: string; price: string };
export type Invoice = { version: 1; seller: string; customer: string; number: string; due: string; recipient: string; items: InvoiceItem[]; total: string };
const LIMIT = 12000;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const quantity = (value: unknown): bigint => {
  if (typeof value !== "string" || value.length > 20 || !/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(value)) throw Error("Invalid quantity");
  const [whole, fraction = ""] = value.split(".");
  const result = BigInt(whole) * BigInt(10_000_000) + BigInt(fraction.padEnd(7, "0"));
  if (result <= BigInt(0)) throw Error("Quantity must be positive");
  return result;
};
export function calculateInvoiceTotal(items: InvoiceItem[]): string {
  if (!Array.isArray(items) || items.length < 1 || items.length > 20) throw Error("Use between 1 and 20 line items");
  let total = BigInt(0);
  for (const item of items) {
    if (!item || !text(item.description, 120)) throw Error("Invalid item description");
    const parsed = parsePaymentAmount(item.price);
    if (!parsed.ok) throw Error("Invalid unit price");
    const product = parsed.value.minorUnits * quantity(item.quantity);
    // Round each line to the nearest stroop, with half a stroop rounded up.
    const amount = (product + BigInt(5_000_000)) / BigInt(10_000_000);
    if (amount <= BigInt(0)) throw Error("Line item rounds to zero");
    total += amount;
    if (total > MAX_STROOPS) throw Error("Invoice exceeds the Stellar amount limit");
  }
  const fraction = (total % BigInt(10_000_000)).toString().padStart(7, "0").replace(/0+$/, "");
  return (total / BigInt(10_000_000)).toString() + (fraction ? "." + fraction : "");
}
function validate(value: unknown): Invoice {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid invoice");
  const v = value as Invoice;
  if (Object.keys(v).sort().join(",") !== "customer,due,items,number,recipient,seller,total,version" ||
    v.version !== 1 || !text(v.seller, 100) || !text(v.customer, 100) || !text(v.number, 40) ||
    typeof v.due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.due) ||
    Number.isNaN(Date.parse(v.due)) || new Date(v.due).toISOString().slice(0, 10) !== v.due ||
    !Array.isArray(v.items) || v.items.some(i => !i || Object.keys(i).sort().join(",") !== "description,price,quantity")) throw Error("Invalid invoice details");
  const total = calculateInvoiceTotal(v.items);
  if (v.total !== total || !createTestnetPaymentRequest(v.recipient, total).ok) throw Error("Invoice total or recipient is invalid");
  return v;
}
async function checksum(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}
/** Checksum detects accidental changes; it does not authenticate the sender. */
export async function invoiceFragment(invoice: Invoice): Promise<string> {
  const encoded = encodeURIComponent(JSON.stringify(validate(invoice)));
  const fragment = "#invoice=" + encoded + "&checksum=" + await checksum(encoded);
  if (fragment.length > LIMIT) throw Error("Invoice link is too large");
  return fragment;
}
export async function parseInvoiceFragment(fragment: string): Promise<Invoice> {
  if (fragment.length > LIMIT || !fragment.startsWith("#invoice=")) throw Error("Invalid or oversized invoice link");
  const match = /^#invoice=([^&]+)&checksum=([a-f0-9]{64})$/.exec(fragment);
  if (!match || await checksum(match[1]) !== match[2]) throw Error("Invoice link was changed or damaged");
  try { return validate(JSON.parse(decodeURIComponent(match[1]))); }
  catch { throw Error("Invoice link contains invalid details"); }
}
export function invoicePaymentPath(invoice: Invoice): string {
  const checked = validate(invoice);
  const request = createTestnetPaymentRequest(checked.recipient, checked.total);
  if (!request.ok) throw Error("Invalid payment request");
  return "/app/requests" + paymentRequestFragment(request.request);
}
