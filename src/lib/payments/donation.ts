import { isValidStellarPublicKey } from "../stellar/address";
import { parsePaymentAmount } from "./money";
import { createTestnetPaymentRequest, paymentRequestFragment, type RequestIssuedAsset } from "./request";
import { STELLAR_TESTNET_HORIZON_URL } from "../stellar/network";

export type Donation = { v: 1; recipient: string; title: string; asset: "XLM" | RequestIssuedAsset; suggestions: string[]; start: string; goal: string | null };
const maxFragment = 4000;
function checked(v: unknown): Donation {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("Invalid donation link");
  const d = v as Donation;
  if (Object.keys(d).sort().join(",") !== "asset,goal,recipient,start,suggestions,title,v" || d.v !== 1 ||
      !isValidStellarPublicKey(d.recipient) || typeof d.title !== "string" || !d.title.trim() ||
      d.title.length > 100 || /[\u0000-\u001f\u007f]/.test(d.title) || !Array.isArray(d.suggestions) ||
      d.suggestions.length > 4 || d.suggestions.some(a => typeof a !== "string" || !parsePaymentAmount(a).ok) ||
      (d.goal !== null && (typeof d.goal !== "string" || !parsePaymentAmount(d.goal).ok)) ||
      typeof d.start !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.start) ||
      Number.isNaN(Date.parse(d.start)) || new Date(d.start).toISOString().slice(0, 10) !== d.start ||
      !createTestnetPaymentRequest(d.recipient, "1", d.asset).ok) throw Error("Invalid donation details");
  return d;
}
export function donationFragment(donation: Donation): string {
  const value = "#donation=" + encodeURIComponent(JSON.stringify(checked(donation)));
  if (value.length > maxFragment) throw Error("Donation link is too large");
  return value;
}
export function parseDonationFragment(fragment: string): Donation {
  if (!fragment.startsWith("#donation=") || fragment.length > maxFragment || fragment.includes("&")) throw Error("Invalid donation link");
  try { return checked(JSON.parse(decodeURIComponent(fragment.slice(10)))); }
  catch { throw Error("Donation link is invalid or damaged"); }
}
export function donationPaymentPath(donation: Donation, amount: string): string {
  const d = checked(donation);
  const request = createTestnetPaymentRequest(d.recipient, amount, d.asset);
  if (!request.ok) throw Error(request.message);
  return "/app/requests" + paymentRequestFragment(request.request);
}
export async function donationProgress(donation: Donation, signal?: AbortSignal): Promise<{ amount: string; incomplete: boolean }> {
  const d = checked(donation);
  const url = new URL(STELLAR_TESTNET_HORIZON_URL + "/accounts/" + d.recipient + "/payments");
  url.searchParams.set("limit", "200"); url.searchParams.set("order", "desc"); url.searchParams.set("include_failed", "false");
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error("Could not load Testnet payments");
  const payload = await response.json();
  const records: unknown = payload?._embedded?.records;
  if (!Array.isArray(records) || records.length > 200) throw Error("Unexpected Testnet response");
  let total = BigInt(0), incomplete = records.length === 200;
  for (const value of records) {
    if (!value || typeof value !== "object") { incomplete = true; continue; }
    const p = value as Record<string, unknown>;
    if (typeof p.created_at !== "string" || Number.isNaN(Date.parse(p.created_at))) { incomplete = true; continue; }
    if (Date.parse(p.created_at) < Date.parse(d.start + "T00:00:00Z")) continue;
    // Other operations can also move funds; do not present this as a complete total.
    if (p.type !== "payment") { incomplete = true; continue; }
    if (p.transaction_successful !== true) { incomplete = true; continue; }
    if (p.to !== d.recipient) continue;
    const matches = d.asset === "XLM" ? p.asset_type === "native" :
      (p.asset_type === "credit_alphanum4" || p.asset_type === "credit_alphanum12") && p.asset_code === d.asset.code && p.asset_issuer === d.asset.issuer;
    if (!matches) continue;
    const amount = parsePaymentAmount(p.amount);
    if (!amount.ok) { incomplete = true; continue; }
    total += amount.value.minorUnits;
  }
  const frac = (total % BigInt(10_000_000)).toString().padStart(7, "0").replace(/0+$/, "");
  return { amount: (total / BigInt(10_000_000)).toString() + (frac ? "." + frac : ""), incomplete };
}
