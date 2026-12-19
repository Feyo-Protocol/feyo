import { withDeadline, limitedJson } from "../async/bounded";
import { parsePaymentAmount } from "../payments/money";
import type { PaymentAsset } from "../payments/intent";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";

const MAX_QUOTE_AGE_MS = 30_000;
export const MAX_PATH_SLIPPAGE_BPS = 500;
export interface StrictReceiveRoute {
  sourceAsset: PaymentAsset;
  sourceAmount: string;
  destinationAsset: PaymentAsset;
  destinationAmount: string;
  path: PaymentAsset[];
  quotedAt: number;
}
export interface ReviewedPathQuote extends StrictReceiveRoute {
  sendMax: string;
  slippageBps: number;
  expiresAt: number;
}
export type PathQuoteResult = {ok:true; routes: StrictReceiveRoute[]} |
  {ok:false; reason:string};
type RecordValue = Record<string, unknown>;
function isRecord(value: unknown): value is RecordValue {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function sameAsset(a: PaymentAsset, b: PaymentAsset): boolean {
  return a.type === b.type && a.code === b.code &&
    (a.type === "native" || (b.type === "issued" && a.issuer === b.issuer));
}
function strictAsset(type: unknown, code: unknown, issuer: unknown): PaymentAsset | null {
  if (type === "native") {
    return (code === undefined || code === null) && (issuer === undefined || issuer === null)
      ? {type:"native",code:"XLM"} : null;
  }
  if ((type !== "credit_alphanum4" && type !== "credit_alphanum12") ||
    typeof code !== "string" || !/^[a-zA-Z0-9]{1,12}$/.test(code) ||
    (type === "credit_alphanum4" && code.length > 4) ||
    (type === "credit_alphanum12" && code.length < 5) ||
    !isValidStellarPublicKey(issuer)) return null;
  return {type:"issued",code,issuer};
}
function assetFromObject(value: unknown): PaymentAsset | null {
  if (!isRecord(value)) return null;
  return strictAsset(value.asset_type, value.asset_code, value.asset_issuer);
}
function route(value: unknown, expected: PaymentAsset, amount: string,
  held: PaymentAsset[], quotedAt: number): StrictReceiveRoute | null {
  if (!isRecord(value) || !Array.isArray(value.path) || value.path.length > 5) return null;
  const sourceAsset = strictAsset(value.source_asset_type, value.source_asset_code, value.source_asset_issuer);
  const destinationAsset = strictAsset(value.destination_asset_type, value.destination_asset_code, value.destination_asset_issuer);
  const sourceAmount = parsePaymentAmount(value.source_amount);
  const destAmount = parsePaymentAmount(value.destination_amount);
  if (!sourceAsset || !destinationAsset || !sourceAmount.ok || !destAmount.ok ||
      !sameAsset(destinationAsset, expected) || destAmount.value.value !== amount ||
      !held.some((asset) => sameAsset(asset, sourceAsset))) return null;
  const path: PaymentAsset[] = [];
  for (const item of value.path) {
    const asset = assetFromObject(item);
    if (!asset) return null;
    path.push(asset);
  }
  return {sourceAsset,sourceAmount:sourceAmount.value.value,destinationAsset,
    destinationAmount:destAmount.value.value,path,quotedAt};
}
function validAsset(value: unknown): value is PaymentAsset {
  if (!isRecord(value)) return false;
  return (value.type === "native" && value.code === "XLM" &&
      Object.keys(value).length === 2) ||
    (value.type === "issued" && typeof value.code === "string" &&
      /^[a-zA-Z0-9]{1,12}$/.test(value.code) && value.code.toUpperCase() !== "XLM" &&
      isValidStellarPublicKey(value.issuer) && Object.keys(value).length === 3);
}

export interface QuoteOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  signal?: AbortSignal;
  timeoutMs?: number;
}
/** Search only canonical Testnet Horizon, using held source assets and exact destination asset. */
async function findPaths(
  source: string, destinationAsset: PaymentAsset, destinationAmount: string,
  heldAssets: PaymentAsset[], options: QuoteOptions = {},
): Promise<PathQuoteResult> {
  const value = parsePaymentAmount(destinationAmount);
  if (!isValidStellarPublicKey(source) || !validAsset(destinationAsset) || !value.ok ||
      !Array.isArray(heldAssets) || !heldAssets.length ||
      !heldAssets.every(validAsset)) return {ok:false,reason:"Invalid Testnet quote parameters."};
  if (options.signal?.aborted) return {ok:false,reason:"Quote request was cancelled."};
  const params = new URLSearchParams({
    source_account:source,
    destination_asset_type:destinationAsset.type === "native" ? "native" :
      destinationAsset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    destination_amount:value.value.value,
  });
  if (destinationAsset.type === "issued") {
    params.set("destination_asset_code", destinationAsset.code);
    params.set("destination_asset_issuer", destinationAsset.issuer);
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  options.signal?.addEventListener("abort",stop,{once:true});
  if (options.signal?.aborted) stop();
  const timer = setTimeout(stop,10_000);
  try {
    const response = await (options.fetchImpl ?? fetch)(
      STELLAR_TESTNET_HORIZON_URL + "/paths/strict-receive?" + params,
      {method:"GET",redirect:"error",credentials:"omit",signal:controller.signal},
    );
    if (!response.ok) return {ok:false,reason:response.status === 404
      ? "No matching payment route was found." : "Testnet Horizon did not return payment routes."};
    const json = await limitedJson(response, controller.signal);
    if (controller.signal.aborted) return {ok:false,reason:"Quote request was cancelled."};
    if (!isRecord(json) || !isRecord(json._embedded) ||
      !Array.isArray(json._embedded.records) || json._embedded.records.length > 100)
      return {ok:false,reason:"Malformed Horizon route response."};
    const at = (options.now ?? Date.now)();
    const routes: StrictReceiveRoute[] = [];
    for (const item of json._embedded.records) {
      const parsed = route(item,destinationAsset,value.value.value,heldAssets,at);
      if (!parsed) return {ok:false,reason:"Horizon returned an invalid or unexpected path."};
      routes.push(parsed);
    }
    return routes.length ? {ok:true,routes} :
      {ok:false,reason:"No available route can deliver the requested asset and amount."};
  } catch {
    return {ok:false,reason:"Could not retrieve Testnet routes. Try again."};
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort",stop);
    controller.abort();
  }
}
export async function findStrictReceivePaths(source: string, destinationAsset: PaymentAsset, destinationAmount: string,
  heldAssets: PaymentAsset[], options: QuoteOptions = {}): Promise<PathQuoteResult> {
  try { return await withDeadline(signal => findPaths(source, destinationAsset, destinationAmount, heldAssets, { ...options, signal }), options); }
  catch { return { ok: false, reason: "Path quote read cancelled, unavailable or timed out. Nothing was signed or sent." }; }
}
export function reviewStrictReceiveQuote(
  quote: StrictReceiveRoute, slippageBps: number,
  now: number = Date.now(),
): {ok:true;quote:ReviewedPathQuote} | {ok:false;reason:string} {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_PATH_SLIPPAGE_BPS)
    return {ok:false,reason:"Slippage must be between 0% and 5%."};
  if (!Number.isSafeInteger(quote.quotedAt) || quote.quotedAt > now ||
    now - quote.quotedAt >= MAX_QUOTE_AGE_MS)
    return {ok:false,reason:"The path quote expired. Request a fresh route before signing."};
  const amount = parsePaymentAmount(quote.sourceAmount);
  if (!amount.ok || !validAsset(quote.sourceAsset) || !validAsset(quote.destinationAsset) ||
      !parsePaymentAmount(quote.destinationAmount).ok ||
      !Array.isArray(quote.path) || quote.path.length > 5 ||
      !quote.path.every(validAsset))
    return {ok:false,reason:"Invalid quoted asset path or send amount."};
  const maxStroops = (amount.value.minorUnits * BigInt(10_000 + slippageBps) + BigInt(9_999)) / BigInt(10_000);
  const maxInteger = BigInt("9223372036854775807");
  if (maxStroops > maxInteger) return {ok:false,reason:"Send limit exceeds Stellar's maximum."};
  const integer = maxStroops / BigInt(10_000_000);
  const decimals = (maxStroops % BigInt(10_000_000)).toString().padStart(7,"0").replace(/0+$/,"");
  const sendMax = decimals ? `${integer}.${decimals}` : String(integer);
  return {ok:true,quote:{...quote,sendMax,slippageBps,expiresAt:quote.quotedAt + MAX_QUOTE_AGE_MS}};
}
