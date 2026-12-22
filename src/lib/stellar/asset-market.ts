import { parsePaymentAmount } from "../payments/money";
import type { Result } from "../result";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";
import { readHorizon } from "./read-provider";

const STROOPS_PER_UNIT = BigInt("10000000");
const ASSET_CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;
const OFFER_ID_PATTERN = /^[0-9]{1,20}$/;
const DEFAULT_BOOK_LIMIT = 20;
const DEFAULT_OFFERS_LIMIT = 10;

export type MarketAsset =
  | { readonly type: "native"; readonly code: "XLM" }
  | { readonly type: "issued"; readonly code: string; readonly issuer: string };

export interface PriceFraction {
  readonly n: bigint;
  readonly d: bigint;
}

export interface OrderBookLevel {
  readonly side: "buy" | "sell";
  /** Price of 1 unit of the target asset in XLM, computed from Horizon's `price_r` fraction. */
  readonly pricePerAssetXlm: string;
  readonly priceFraction: PriceFraction;
  readonly priceExact: boolean;
  /** Amount of the target issued asset being bought or sold at this level. */
  readonly assetAmount: string;
  readonly assetAmountStroops: bigint;
  readonly assetAmountExact: boolean;
  /** Amount of XLM offered or asked at this level. */
  readonly xlmAmount: string;
  readonly xlmAmountStroops: bigint;
  readonly xlmAmountExact: boolean;
}

export interface AssetOrderBook {
  readonly asset: { readonly code: string; readonly issuer: string };
  readonly reversedPair: boolean;
  readonly buyOffers: readonly OrderBookLevel[];
  readonly sellOffers: readonly OrderBookLevel[];
}

export interface AccountOpenOffer {
  readonly id: string;
  readonly pagingToken: string;
  readonly seller: string;
  readonly selling: MarketAsset;
  readonly buying: MarketAsset;
  /** Remaining amount of `selling` asset left in the offer; this is also the balance locked. */
  readonly amountLeft: string;
  readonly amountLeftStroops: bigint;
  /** Exact balance locked by this offer in the `selling` asset. */
  readonly lockedAmount: string;
  readonly lockedAsset: MarketAsset;
  /** Exact buying amount expected for the remaining offer, computed from `price_r`. */
  readonly expectedBuyingAmount: string;
  readonly expectedBuyingExact: boolean;
  /** Price of 1 unit of `selling` in `buying` units, computed from `price_r`. */
  readonly pricePerSellingUnit: string;
  readonly priceFraction: PriceFraction;
  readonly priceExact: boolean;
  readonly lastModifiedTime?: string;
}

export interface OpenOffersPage {
  readonly offers: AccountOpenOffer[];
  readonly malformed: number;
  readonly nextCursor: string | null;
}

export interface OpenOffersList {
  readonly offers: AccountOpenOffer[];
  readonly malformed: number;
  readonly nextCursor: string | null;
}

export type MarketReadErrorCode =
  | "invalid_input"
  | "unfunded_account"
  | "rate_limited"
  | "unavailable"
  | "malformed_response";

export interface MarketReadError {
  readonly code: MarketReadErrorCode;
  readonly message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatStroops(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_UNIT;
  const fraction = (stroops % STROOPS_PER_UNIT)
    .toString()
    .padStart(7, "0")
    .replace(/0+$/, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
}

export function parsePriceFraction(raw: unknown): PriceFraction | null {
  if (!isRecord(raw)) return null;
  const { n, d } = raw;
  if (typeof n !== "number" || typeof d !== "number") return null;
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n <= 0 || d <= 0) return null;
  return { n: BigInt(n), d: BigInt(d) };
}

export function compareFractions(a: PriceFraction, b: PriceFraction): number {
  const left = a.n * b.d;
  const right = b.n * a.d;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function multiplyStroopsByFraction(
  amountStroops: bigint,
  numerator: bigint,
  denominator: bigint,
): { stroops: bigint; formatted: string; exact: boolean } {
  const product = amountStroops * numerator;
  const quotient = product / denominator;
  const remainder = product % denominator;
  const rounded = remainder * BigInt(2) >= denominator ? quotient + BigInt(1) : quotient;
  return {
    stroops: rounded,
    formatted: formatStroops(rounded),
    exact: remainder === BigInt(0),
  };
}

export function formatFractionPrice(fraction: PriceFraction): {
  decimal: string;
  exact: boolean;
  label: string;
} {
  const scaled = fraction.n * STROOPS_PER_UNIT;
  const quotient = scaled / fraction.d;
  const remainder = scaled % fraction.d;
  const rounded = remainder * BigInt(2) >= fraction.d ? quotient + BigInt(1) : quotient;
  const label = `${fraction.n.toString()}/${fraction.d.toString()}`;
  if (rounded === BigInt(0)) {
    const microScale = BigInt("1000000000000"); // 12 decimals for tiny prices
    const microNum = fraction.n * microScale;
    const mq = microNum / fraction.d;
    const mrem = microNum % fraction.d;
    const mround = mrem * BigInt(2) >= fraction.d ? mq + BigInt(1) : mq;
    if (mround === BigInt(0)) {
      return { decimal: "< 0.000000000001", exact: false, label };
    }
    const whole = mround / microScale;
    const frac = (mround % microScale).toString().padStart(12, "0").replace(/0+$/, "");
    return {
      decimal: frac.length > 0 ? `${whole}.${frac}` : whole.toString(),
      exact: mrem === BigInt(0),
      label,
    };
  }
  return {
    decimal: formatStroops(rounded),
    exact: remainder === BigInt(0),
    label,
  };
}

export function parseHorizonMarketAsset(raw: unknown): MarketAsset | null {
  if (!isRecord(raw)) return null;
  if (raw.asset_type === "native") {
    return raw.asset_code === undefined && raw.asset_issuer === undefined
      ? { type: "native", code: "XLM" }
      : null;
  }
  if (raw.asset_type !== "credit_alphanum4" && raw.asset_type !== "credit_alphanum12") {
    return null;
  }
  const code = raw.asset_code;
  const issuer = raw.asset_issuer;
  if (typeof code !== "string" || !ASSET_CODE_PATTERN.test(code) || !isValidStellarPublicKey(issuer)) {
    return null;
  }
  if ((raw.asset_type === "credit_alphanum4") !== (code.length <= 4)) return null;
  return { type: "issued", code, issuer };
}

export function sameMarketAsset(left: MarketAsset, right: MarketAsset): boolean {
  if (left.type !== right.type || left.code !== right.code) return false;
  return left.type === "native" || (right.type === "issued" && left.issuer === right.issuer);
}

function parseBookEntryRaw(entry: unknown): { amountStroops: bigint; amountCanonical: string; priceR: PriceFraction } | null {
  if (!isRecord(entry)) return null;
  const parsedAmount = parsePaymentAmount(entry.amount);
  const priceR = parsePriceFraction(entry.price_r);
  if (!parsedAmount.ok || !priceR) return null;
  return {
    amountStroops: parsedAmount.value.minorUnits,
    amountCanonical: parsedAmount.value.value,
    priceR,
  };
}

/**
 * Parses a Horizon `/order_book` payload for `targetAsset` against native XLM.
 * Supports both normal (`base = asset, counter = XLM`) and reversed (`base = XLM, counter = asset`)
 * responses, using exact `price_r` fraction math and strictly rejecting any different issuer.
 */
export function parseOrderBookAgainstXlm(
  payload: unknown,
  targetAsset: { code: string; issuer: string },
): Result<AssetOrderBook, MarketReadError> {
  if (!ASSET_CODE_PATTERN.test(targetAsset.code) || targetAsset.code.toUpperCase() === "XLM" || !isValidStellarPublicKey(targetAsset.issuer)) {
    return { ok: false, error: { code: "invalid_input", message: "Enter a valid asset code and full issuer G-address." } };
  }
  if (!isRecord(payload)) {
    return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon returned an unexpected order book response." } };
  }
  const base = parseHorizonMarketAsset(payload.base);
  const counter = parseHorizonMarketAsset(payload.counter);
  if (!base || !counter) {
    return { ok: false, error: { code: "malformed_response", message: "Order book response did not include valid base and counter assets." } };
  }

  const target: MarketAsset = { type: "issued", code: targetAsset.code, issuer: targetAsset.issuer };
  const isNormal = sameMarketAsset(base, target) && counter.type === "native";
  const isReversed = base.type === "native" && sameMarketAsset(counter, target);
  if (!isNormal && !isReversed) {
    return {
      ok: false,
      error: {
        code: "malformed_response",
        message: "Horizon returned an order book for a different asset or issuer. Refusing to mix assets.",
      },
    };
  }

  if (!Array.isArray(payload.bids) || !Array.isArray(payload.asks)) {
    return { ok: false, error: { code: "malformed_response", message: "Order book response is missing bids or asks." } };
  }

  const buyOffers: OrderBookLevel[] = [];
  const sellOffers: OrderBookLevel[] = [];

  if (!isReversed) {
    for (const rawBid of payload.bids) {
      const entry = parseBookEntryRaw(rawBid);
      if (!entry) return { ok: false, error: { code: "malformed_response", message: "Order book contained an invalid buy offer." } };
      // In normal orientation (base = target, counter = XLM), bid.amount is XLM offered and price_r is XLM per 1 target.
      const baseCalc = multiplyStroopsByFraction(entry.amountStroops, entry.priceR.d, entry.priceR.n);
      const priceInfo = formatFractionPrice(entry.priceR);
      buyOffers.push({
        side: "buy",
        pricePerAssetXlm: priceInfo.decimal,
        priceFraction: entry.priceR,
        priceExact: priceInfo.exact,
        assetAmount: baseCalc.formatted,
        assetAmountStroops: baseCalc.stroops,
        assetAmountExact: baseCalc.exact,
        xlmAmount: entry.amountCanonical,
        xlmAmountStroops: entry.amountStroops,
        xlmAmountExact: true,
      });
    }
    for (const rawAsk of payload.asks) {
      const entry = parseBookEntryRaw(rawAsk);
      if (!entry) return { ok: false, error: { code: "malformed_response", message: "Order book contained an invalid sell offer." } };
      // In normal orientation (base = target, counter = XLM), ask.amount is target offered for sale and price_r is XLM per 1 target.
      const counterCalc = multiplyStroopsByFraction(entry.amountStroops, entry.priceR.n, entry.priceR.d);
      const priceInfo = formatFractionPrice(entry.priceR);
      sellOffers.push({
        side: "sell",
        pricePerAssetXlm: priceInfo.decimal,
        priceFraction: entry.priceR,
        priceExact: priceInfo.exact,
        assetAmount: entry.amountCanonical,
        assetAmountStroops: entry.amountStroops,
        assetAmountExact: true,
        xlmAmount: counterCalc.formatted,
        xlmAmountStroops: counterCalc.stroops,
        xlmAmountExact: counterCalc.exact,
      });
    }
  } else {
    // Reversed orientation (base = XLM, counter = target):
    // Horizon asks sell XLM for target -> buyers of target with XLM (buyOffers).
    // Horizon bids buy XLM with target -> sellers of target for XLM (sellOffers).
    for (const rawAsk of payload.asks) {
      const entry = parseBookEntryRaw(rawAsk);
      if (!entry) return { ok: false, error: { code: "malformed_response", message: "Order book contained an invalid offer." } };
      // ask.amount is XLM; ask.price_r is target per 1 XLM -> inverted price (XLM per 1 target) = d / n.
      const xlmPerTarget: PriceFraction = { n: entry.priceR.d, d: entry.priceR.n };
      const assetCalc = multiplyStroopsByFraction(entry.amountStroops, entry.priceR.n, entry.priceR.d);
      const priceInfo = formatFractionPrice(xlmPerTarget);
      buyOffers.push({
        side: "buy",
        pricePerAssetXlm: priceInfo.decimal,
        priceFraction: xlmPerTarget,
        priceExact: priceInfo.exact,
        assetAmount: assetCalc.formatted,
        assetAmountStroops: assetCalc.stroops,
        assetAmountExact: assetCalc.exact,
        xlmAmount: entry.amountCanonical,
        xlmAmountStroops: entry.amountStroops,
        xlmAmountExact: true,
      });
    }
    for (const rawBid of payload.bids) {
      const entry = parseBookEntryRaw(rawBid);
      if (!entry) return { ok: false, error: { code: "malformed_response", message: "Order book contained an invalid offer." } };
      // bid.amount is target (counter); bid.price_r is target per 1 XLM -> inverted price (XLM per 1 target) = d / n.
      const xlmPerTarget: PriceFraction = { n: entry.priceR.d, d: entry.priceR.n };
      const xlmCalc = multiplyStroopsByFraction(entry.amountStroops, entry.priceR.d, entry.priceR.n);
      const priceInfo = formatFractionPrice(xlmPerTarget);
      sellOffers.push({
        side: "sell",
        pricePerAssetXlm: priceInfo.decimal,
        priceFraction: xlmPerTarget,
        priceExact: priceInfo.exact,
        assetAmount: entry.amountCanonical,
        assetAmountStroops: entry.amountStroops,
        assetAmountExact: true,
        xlmAmount: xlmCalc.formatted,
        xlmAmountStroops: xlmCalc.stroops,
        xlmAmountExact: xlmCalc.exact,
      });
    }
  }

  buyOffers.sort((a, b) => compareFractions(b.priceFraction, a.priceFraction));
  sellOffers.sort((a, b) => compareFractions(a.priceFraction, b.priceFraction));

  return {
    ok: true,
    value: {
      asset: { code: targetAsset.code, issuer: targetAsset.issuer },
      reversedPair: isReversed,
      buyOffers,
      sellOffers,
    },
  };
}

export async function fetchOrderBookAgainstXlm(
  code: string,
  issuer: string,
  options: {
    reversePair?: boolean;
    limit?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    horizonUrl?: string;
    timeoutMs?: number;
  } = {},
): Promise<Result<AssetOrderBook, MarketReadError>> {
  const trimmedCode = code.trim();
  const trimmedIssuer = issuer.trim();
  if (!ASSET_CODE_PATTERN.test(trimmedCode) || trimmedCode.toUpperCase() === "XLM" || !isValidStellarPublicKey(trimmedIssuer)) {
    return {
      ok: false,
      error: { code: "invalid_input", message: "Enter an issued asset code (1–12 characters, not XLM) and full issuer G-address." },
    };
  }
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? DEFAULT_BOOK_LIMIT), 1), 200);
  const assetType = trimmedCode.length <= 4 ? "credit_alphanum4" : "credit_alphanum12";
  const params = new URLSearchParams({ limit: String(limit) });
  if (options.reversePair) {
    params.set("selling_asset_type", "native");
    params.set("buying_asset_type", assetType);
    params.set("buying_asset_code", trimmedCode);
    params.set("buying_asset_issuer", trimmedIssuer);
  } else {
    params.set("selling_asset_type", assetType);
    params.set("selling_asset_code", trimmedCode);
    params.set("selling_asset_issuer", trimmedIssuer);
    params.set("buying_asset_type", "native");
  }

  const baseHorizon = (options.horizonUrl ?? STELLAR_TESTNET_HORIZON_URL).replace(/\/+$/, "");
  const res = await readHorizon(`${baseHorizon}/order_book?${params.toString()}`, options.fetchImpl ?? fetch, options.timeoutMs ?? 15_000, options.signal);
  if (res.kind === "unavailable") {
    return { ok: false, error: { code: "unavailable", message: "Could not reach Testnet Horizon for the order book." } };
  }
  if (res.kind === "malformed") {
    return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon returned an unreadable order book." } };
  }
  if (res.status === 429) {
    return { ok: false, error: { code: "rate_limited", message: "Testnet Horizon rate-limited this request. Wait a moment and try again." } };
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: { code: "unavailable", message: `Testnet Horizon returned HTTP ${res.status} for the order book.` } };
  }
  return parseOrderBookAgainstXlm(res.body, { code: trimmedCode, issuer: trimmedIssuer });
}

export function parseOpenOfferRecord(raw: unknown, expectedAccount: string): AccountOpenOffer | null {
  if (!isRecord(raw)) return null;
  const rawId = typeof raw.id === "number" && Number.isSafeInteger(raw.id) && raw.id >= 0
    ? String(raw.id)
    : typeof raw.id === "string"
      ? raw.id
      : null;
  if (!rawId || !OFFER_ID_PATTERN.test(rawId)) return null;
  if (typeof raw.paging_token !== "string" || !raw.paging_token || raw.paging_token.length > 200) return null;
  if (raw.seller !== expectedAccount) return null;
  const selling = parseHorizonMarketAsset(raw.selling);
  const buying = parseHorizonMarketAsset(raw.buying);
  if (!selling || !buying || sameMarketAsset(selling, buying)) return null;
  const parsedAmount = parsePaymentAmount(raw.amount);
  const priceR = parsePriceFraction(raw.price_r);
  if (!parsedAmount.ok || !priceR) return null;

  const buyingCalc = multiplyStroopsByFraction(parsedAmount.value.minorUnits, priceR.n, priceR.d);
  const priceInfo = formatFractionPrice(priceR);
  const lastModifiedTime = typeof raw.last_modified_time === "string" && Number.isFinite(Date.parse(raw.last_modified_time))
    ? raw.last_modified_time
    : undefined;

  return {
    id: rawId,
    pagingToken: raw.paging_token,
    seller: expectedAccount,
    selling,
    buying,
    amountLeft: parsedAmount.value.value,
    amountLeftStroops: parsedAmount.value.minorUnits,
    lockedAmount: parsedAmount.value.value,
    lockedAsset: selling,
    expectedBuyingAmount: buyingCalc.formatted,
    expectedBuyingExact: buyingCalc.exact,
    pricePerSellingUnit: priceInfo.decimal,
    priceFraction: priceR,
    priceExact: priceInfo.exact,
    ...(lastModifiedTime ? { lastModifiedTime } : {}),
  };
}

export function parseOpenOffersPage(
  payload: unknown,
  expectedAccount: string,
  previousCursor?: string,
): Result<OpenOffersPage, MarketReadError> {
  const records = isRecord(payload) && isRecord(payload._embedded) ? payload._embedded.records : undefined;
  if (!Array.isArray(records)) {
    return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon returned an unexpected offers page." } };
  }
  const offers: AccountOpenOffer[] = [];
  let malformed = 0;
  let lastToken: string | null = null;
  for (const record of records) {
    if (isRecord(record) && typeof record.paging_token === "string" && record.paging_token.length > 0 && record.paging_token.length <= 200) {
      lastToken = record.paging_token;
    }
    const parsed = parseOpenOfferRecord(record, expectedAccount);
    if (parsed) offers.push(parsed);
    else malformed += 1;
  }
  const nextCursor = records.length === 0 || !lastToken || lastToken === previousCursor ? null : lastToken;
  return { ok: true, value: { offers, malformed, nextCursor } };
}

export async function fetchAccountOpenOffers(
  account: string,
  options: {
    cursor?: string;
    limit?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    horizonUrl?: string;
    timeoutMs?: number;
  } = {},
): Promise<Result<OpenOffersPage, MarketReadError>> {
  if (!isValidStellarPublicKey(account)) {
    return { ok: false, error: { code: "invalid_input", message: "Connect a valid Testnet account first." } };
  }
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? DEFAULT_OFFERS_LIMIT), 1), 200);
  const baseHorizon = (options.horizonUrl ?? STELLAR_TESTNET_HORIZON_URL).replace(/\/+$/, "");
  const url = new URL(`${baseHorizon}/accounts/${encodeURIComponent(account)}/offers`);
  url.searchParams.set("order", "asc");
  url.searchParams.set("limit", String(limit));
  if (options.cursor !== undefined) {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(options.cursor)) {
      return { ok: false, error: { code: "invalid_input", message: "Invalid offers paging cursor." } };
    }
    url.searchParams.set("cursor", options.cursor);
  }
  const res = await readHorizon(url.toString(), options.fetchImpl ?? fetch, options.timeoutMs ?? 15_000, options.signal);
  if (res.kind === "unavailable") {
    return { ok: false, error: { code: "unavailable", message: "Could not reach Testnet Horizon for open offers." } };
  }
  if (res.kind === "malformed") {
    return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon returned an unreadable offers page." } };
  }
  if (res.status === 404) {
    return { ok: false, error: { code: "unfunded_account", message: "This account is not funded on Testnet yet, so it has no open offers." } };
  }
  if (res.status === 429) {
    return { ok: false, error: { code: "rate_limited", message: "Testnet Horizon is rate-limiting requests. Wait a moment and try again." } };
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: { code: "unavailable", message: `Testnet Horizon returned HTTP ${res.status} for open offers.` } };
  }
  return parseOpenOffersPage(res.body, account, options.cursor);
}

/** Appends a cursor page of open offers while deduplicating by offer ID. */
export function appendOpenOffersPage(
  list: OpenOffersList | null,
  page: OpenOffersPage,
): OpenOffersList {
  const offers = [...(list?.offers ?? [])];
  const seen = new Set(list?.offers.map((offer) => offer.id));
  for (const offer of page.offers) {
    if (seen.has(offer.id)) continue;
    seen.add(offer.id);
    offers.push(offer);
  }
  return {
    offers,
    malformed: (list?.malformed ?? 0) + page.malformed,
    nextCursor: page.nextCursor,
  };
}
