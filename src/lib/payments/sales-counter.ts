import { parsePaymentAmount, STELLAR_AMOUNT_DECIMALS } from "./money";
import {
  createTestnetPaymentRequest,
  isIssuedRequestAsset,
  paymentRequestFragment,
  type RequestIssuedAsset,
} from "./request";
import { isValidStellarDestinationAddress, isValidStellarPublicKey } from "../stellar/address";
import {
  matchesAmountAndAsset,
  type IncomingAsset,
  type IncomingPayment,
} from "../stellar/incoming-payments";
import {
  isVerifiedTestnetPaymentEvidence,
  prepareTestnetPaymentVerification,
  type PreparedTestnetPaymentVerification,
  type VerifiedTestnetPaymentEvidence,
} from "../stellar/payment-verification";
import { csvCell } from "../stellar/statement";

export const COUNTER_SETUP_STORAGE_KEY = "feyo.testnet.counter-setup.v1";
export const COUNTER_SALES_STORAGE_KEY = "feyo.testnet.counter-sales.v1";
export const MAX_COUNTER_SALES = 200;

const MAX_STORAGE_LENGTH = 200_000;
const STROOPS_PER_UNIT = BigInt(10) ** BigInt(STELLAR_AMOUNT_DECIMALS);
const ID_PATTERN = /^[A-Za-z0-9_-]{6,80}$/;
const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const OPERATION_ID_PATTERN = /^[0-9]{1,20}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const ASSET_CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;

export type CounterAsset = "XLM" | RequestIssuedAsset;

export interface CounterSetup {
  readonly network: "testnet";
  readonly destination: string;
  readonly asset: CounterAsset;
}

export type CounterSaleState =
  | "waiting"
  | "possible_match"
  | "verified"
  | "unverified"
  | "cancelled";

export interface CounterMatchedPayment {
  readonly operationId: string;
  readonly transactionHash: string;
  readonly from: string;
  readonly to: string;
  readonly amount: string;
  readonly asset: IncomingAsset;
  readonly createdAt: string;
}

export interface CounterVerificationRecord {
  readonly ledger: number;
  readonly ledgerClosedAt: string;
  readonly verifiedAt: string;
  readonly transactionHash: string;
  readonly operationId: string;
}

export interface CounterSale {
  readonly id: string;
  readonly createdAt: string;
  readonly dayKey: string;
  readonly destination: string;
  readonly asset: CounterAsset;
  /** Canonical decimal string (no trailing fractional zeros). */
  readonly amount: string;
  /** Exact integer stroops serialized as a base-10 string. */
  readonly amountStroops: string;
  readonly state: CounterSaleState;
  readonly matchedPayment?: CounterMatchedPayment;
  readonly verification?: CounterVerificationRecord;
  readonly rejectedOperationIds: readonly string[];
  readonly closedAt?: string;
  readonly watchCheckpoint?: string;
}

export interface ParsedCounterSetup {
  readonly setup: CounterSetup | null;
  readonly damaged: boolean;
}

export interface ParsedCounterSales {
  readonly sales: CounterSale[];
  readonly activeSaleId: string | null;
  readonly damaged: boolean;
}

export interface DailyAssetTotal {
  readonly assetKey: string;
  readonly asset: CounterAsset;
  readonly count: number;
  readonly totalStroops: bigint;
  readonly formattedTotal: string;
}

export interface DailySummaryBucket {
  readonly count: number;
  readonly sales: CounterSale[];
  readonly totalsByAsset: DailyAssetTotal[];
}

export interface DailySalesSummary {
  readonly dayKey: string;
  readonly totalSalesCount: number;
  readonly verified: DailySummaryBucket;
  readonly unverified: DailySummaryBucket;
  readonly cancelled: DailySummaryBucket;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCanonicalIso(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

export function formatCounterStroops(minorUnits: bigint): string {
  const negative = minorUnits < BigInt(0);
  const abs = negative ? -minorUnits : minorUnits;
  const whole = abs / STROOPS_PER_UNIT;
  const fraction = (abs % STROOPS_PER_UNIT)
    .toString()
    .padStart(STELLAR_AMOUNT_DECIMALS, "0")
    .replace(/0+$/, "");
  const formatted = fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
  return negative ? `-${formatted}` : formatted;
}

export function localDayKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function counterAssetCode(asset: CounterAsset): string {
  return isIssuedRequestAsset(asset) ? asset.code : "XLM";
}

export function counterAssetKey(asset: CounterAsset): string {
  return isIssuedRequestAsset(asset) ? `issued:${asset.code}:${asset.issuer}` : "native:XLM";
}

export function toIncomingAsset(asset: CounterAsset): IncomingAsset {
  return isIssuedRequestAsset(asset)
    ? { type: "issued", code: asset.code, issuer: asset.issuer }
    : { type: "native", code: "XLM" };
}

/**
 * Pure number-pad reducer for fast phone entry. Keeps at most 7 fractional digits
 * and prevents malformed decimals without using floating-point math.
 */
export function applyKeypadInput(current: string, key: string): string {
  if (key === "clear") return "";
  if (key === "backspace") return current.slice(0, -1);
  if (key === ".") {
    if (current.includes(".")) return current;
    return current.length === 0 ? "0." : `${current}.`;
  }
  if (!/^[0-9]$/.test(key)) return current;
  const dotIndex = current.indexOf(".");
  if (dotIndex !== -1) {
    const fraction = current.slice(dotIndex + 1);
    if (fraction.length >= STELLAR_AMOUNT_DECIMALS) return current;
    return current + key;
  }
  if (current === "0") return key;
  // Stellar max int64 stroops is 922,337,203,685.4775807 (12 whole digits).
  if (current.length >= 12) return current;
  return current + key;
}

export function createCounterSetup(
  destination: string,
  asset: CounterAsset = "XLM",
): { ok: true; setup: CounterSetup } | { ok: false; message: string } {
  const trimmedDest = destination.trim();
  const normalizedAsset: CounterAsset = isIssuedRequestAsset(asset)
    ? { code: asset.code.trim(), issuer: asset.issuer.trim() }
    : "XLM";
  const checked = createTestnetPaymentRequest(trimmedDest, "1", normalizedAsset);
  if (!checked.ok) return { ok: false, message: checked.message };
  return {
    ok: true,
    setup: Object.freeze({
      network: "testnet",
      destination: checked.request.destination,
      asset: checked.request.asset,
    }),
  };
}

function validateStoredAsset(value: unknown): CounterAsset | null {
  if (value === "XLM") return "XLM";
  if (!isRecord(value)) return null;
  if (
    Object.keys(value).length !== 2 ||
    typeof value.code !== "string" ||
    typeof value.issuer !== "string" ||
    !ASSET_CODE_PATTERN.test(value.code) ||
    value.code.toUpperCase() === "XLM" ||
    !isValidStellarPublicKey(value.issuer)
  ) {
    return null;
  }
  return Object.freeze({ code: value.code, issuer: value.issuer });
}

function validateStoredIncomingAsset(value: unknown): IncomingAsset | null {
  if (!isRecord(value)) return null;
  if (value.type === "native") {
    return value.code === "XLM" && Object.keys(value).length === 2
      ? Object.freeze({ type: "native", code: "XLM" })
      : null;
  }
  if (
    value.type === "issued" &&
    Object.keys(value).length === 3 &&
    typeof value.code === "string" &&
    ASSET_CODE_PATTERN.test(value.code) &&
    isValidStellarPublicKey(value.issuer)
  ) {
    return Object.freeze({ type: "issued", code: value.code, issuer: value.issuer });
  }
  return null;
}

function validateMatchedPayment(value: unknown): CounterMatchedPayment | null {
  if (!isRecord(value)) return null;
  const allowed = new Set(["operationId", "transactionHash", "from", "to", "amount", "asset", "createdAt"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return null;
  if (typeof value.operationId !== "string" || !OPERATION_ID_PATTERN.test(value.operationId)) return null;
  if (typeof value.transactionHash !== "string" || !HASH_PATTERN.test(value.transactionHash)) return null;
  if (!isValidStellarPublicKey(value.from) || !isValidStellarDestinationAddress(value.to)) return null;
  if (typeof value.amount !== "string" || !parsePaymentAmount(value.amount).ok) return null;
  if (!isCanonicalIso(value.createdAt)) return null;
  const asset = validateStoredIncomingAsset(value.asset);
  if (!asset) return null;
  return Object.freeze({
    operationId: value.operationId,
    transactionHash: value.transactionHash,
    from: value.from,
    to: value.to,
    amount: value.amount,
    asset,
    createdAt: value.createdAt,
  });
}

function validateVerificationRecord(value: unknown): CounterVerificationRecord | null {
  if (!isRecord(value)) return null;
  const allowed = new Set(["ledger", "ledgerClosedAt", "verifiedAt", "transactionHash", "operationId"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return null;
  if (!Number.isSafeInteger(value.ledger) || (value.ledger as number) <= 0) return null;
  if (!isCanonicalIso(value.ledgerClosedAt) || !isCanonicalIso(value.verifiedAt)) return null;
  if (typeof value.transactionHash !== "string" || !HASH_PATTERN.test(value.transactionHash)) return null;
  if (typeof value.operationId !== "string" || !OPERATION_ID_PATTERN.test(value.operationId)) return null;
  return Object.freeze({
    ledger: value.ledger as number,
    ledgerClosedAt: value.ledgerClosedAt,
    verifiedAt: value.verifiedAt,
    transactionHash: value.transactionHash,
    operationId: value.operationId,
  });
}

function validateCounterSale(value: unknown): CounterSale | null {
  if (!isRecord(value)) return null;
  const allowed = new Set([
    "id",
    "createdAt",
    "dayKey",
    "destination",
    "asset",
    "amount",
    "amountStroops",
    "state",
    "matchedPayment",
    "verification",
    "rejectedOperationIds",
    "closedAt",
    "watchCheckpoint",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return null;
  if (typeof value.id !== "string" || !ID_PATTERN.test(value.id)) return null;
  if (!isCanonicalIso(value.createdAt)) return null;
  if (typeof value.dayKey !== "string" || !DAY_KEY_PATTERN.test(value.dayKey)) return null;
  if (!isValidStellarDestinationAddress(value.destination)) return null;
  const asset = validateStoredAsset(value.asset);
  if (!asset) return null;
  if (typeof value.amount !== "string") return null;
  const parsedAmount = parsePaymentAmount(value.amount);
  if (!parsedAmount.ok) return null;
  if (
    typeof value.amountStroops !== "string" ||
    !/^[1-9]\d{0,18}$/.test(value.amountStroops) ||
    BigInt(value.amountStroops) !== parsedAmount.value.minorUnits
  ) {
    return null;
  }
  const states: readonly CounterSaleState[] = ["waiting", "possible_match", "verified", "unverified", "cancelled"];
  if (typeof value.state !== "string" || !states.includes(value.state as CounterSaleState)) return null;
  const state = value.state as CounterSaleState;
  const matchedPayment = value.matchedPayment !== undefined ? validateMatchedPayment(value.matchedPayment) : undefined;
  if (value.matchedPayment !== undefined && !matchedPayment) return null;
  const verification = value.verification !== undefined ? validateVerificationRecord(value.verification) : undefined;
  if (value.verification !== undefined && !verification) return null;
  if (state === "possible_match" && !matchedPayment) return null;
  if (state === "verified" && (!matchedPayment || !verification)) return null;
  if (!Array.isArray(value.rejectedOperationIds)) return null;
  const rejectedOperationIds: string[] = [];
  for (const opId of value.rejectedOperationIds) {
    if (typeof opId !== "string" || !OPERATION_ID_PATTERN.test(opId)) return null;
    if (!rejectedOperationIds.includes(opId)) rejectedOperationIds.push(opId);
  }
  if (value.closedAt !== undefined && !isCanonicalIso(value.closedAt)) return null;
  if (value.watchCheckpoint !== undefined && (typeof value.watchCheckpoint !== "string" || !OPERATION_ID_PATTERN.test(value.watchCheckpoint))) {
    return null;
  }

  return Object.freeze({
    id: value.id,
    createdAt: value.createdAt,
    dayKey: value.dayKey,
    destination: value.destination,
    asset,
    amount: parsedAmount.value.value,
    amountStroops: parsedAmount.value.minorUnits.toString(),
    state,
    ...(matchedPayment ? { matchedPayment } : {}),
    ...(verification ? { verification } : {}),
    rejectedOperationIds: Object.freeze(rejectedOperationIds),
    ...(value.closedAt !== undefined ? { closedAt: value.closedAt } : {}),
    ...(value.watchCheckpoint !== undefined ? { watchCheckpoint: value.watchCheckpoint } : {}),
  });
}

export function parseCounterSetup(raw: string | null): ParsedCounterSetup {
  if (raw === null || raw === "") return { setup: null, damaged: false };
  if (raw.length > 4096) return { setup: null, damaged: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { setup: null, damaged: true };
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.setup) || Object.keys(parsed).length !== 2) {
    return { setup: null, damaged: true };
  }
  const setupRecord = parsed.setup;
  if (setupRecord.network !== "testnet" || typeof setupRecord.destination !== "string") {
    return { setup: null, damaged: true };
  }
  const asset = validateStoredAsset(setupRecord.asset);
  if (!asset) return { setup: null, damaged: true };
  const checked = createCounterSetup(setupRecord.destination, asset);
  if (!checked.ok) return { setup: null, damaged: true };
  return { setup: checked.setup, damaged: false };
}

export function readCounterSetup(storage: Pick<Storage, "getItem"> | null | undefined): ParsedCounterSetup {
  if (!storage) return { setup: null, damaged: false };
  try {
    return parseCounterSetup(storage.getItem(COUNTER_SETUP_STORAGE_KEY));
  } catch {
    return { setup: null, damaged: true };
  }
}

export function writeCounterSetup(
  storage: Pick<Storage, "setItem"> | null | undefined,
  setup: CounterSetup,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(COUNTER_SETUP_STORAGE_KEY, JSON.stringify({ version: 1, setup }));
    return true;
  } catch {
    return false;
  }
}

export function parseCounterSales(raw: string | null): ParsedCounterSales {
  if (raw === null || raw === "") return { sales: [], activeSaleId: null, damaged: false };
  if (raw.length > MAX_STORAGE_LENGTH) return { sales: [], activeSaleId: null, damaged: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { sales: [], activeSaleId: null, damaged: true };
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.sales) ||
    (parsed.activeSaleId !== null && typeof parsed.activeSaleId !== "string") ||
    Object.keys(parsed).length !== 3
  ) {
    return { sales: [], activeSaleId: null, damaged: true };
  }

  let damaged = parsed.sales.length > MAX_COUNTER_SALES;
  const seenIds = new Set<string>();
  const claimedOps = new Set<string>();
  const valid: CounterSale[] = [];

  for (const item of parsed.sales.slice(0, MAX_COUNTER_SALES)) {
    const sale = validateCounterSale(item);
    if (!sale || seenIds.has(sale.id)) {
      damaged = true;
      continue;
    }
    // Enforce 1-to-1 invariant even when loading from storage.
    if (sale.state !== "cancelled" && sale.matchedPayment) {
      if (claimedOps.has(sale.matchedPayment.operationId)) {
        damaged = true;
        continue;
      }
      claimedOps.add(sale.matchedPayment.operationId);
    }
    seenIds.add(sale.id);
    valid.push(sale);
  }

  const activeSaleId =
    typeof parsed.activeSaleId === "string" && seenIds.has(parsed.activeSaleId)
      ? parsed.activeSaleId
      : null;

  return { sales: valid, activeSaleId, damaged };
}

export function serializeCounterSales(
  sales: readonly CounterSale[],
  activeSaleId: string | null,
): string {
  return JSON.stringify({
    version: 1,
    activeSaleId,
    sales: sales.slice(0, MAX_COUNTER_SALES),
  });
}

export function readCounterSales(storage: Pick<Storage, "getItem"> | null | undefined): ParsedCounterSales {
  if (!storage) return { sales: [], activeSaleId: null, damaged: false };
  try {
    return parseCounterSales(storage.getItem(COUNTER_SALES_STORAGE_KEY));
  } catch {
    return { sales: [], activeSaleId: null, damaged: true };
  }
}

export function writeCounterSales(
  storage: Pick<Storage, "setItem"> | null | undefined,
  sales: readonly CounterSale[],
  activeSaleId: string | null,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(COUNTER_SALES_STORAGE_KEY, serializeCounterSales(sales, activeSaleId));
    return true;
  } catch {
    return false;
  }
}

export interface CreateSaleOptions {
  readonly now?: Date;
  readonly id?: string;
  readonly watchCheckpoint?: string;
}

export function createCounterSale(
  setup: CounterSetup,
  amountInput: string,
  options: CreateSaleOptions = {},
): { ok: true; sale: CounterSale; requestFragment: string } | { ok: false; message: string } {
  const checkedSetup = createCounterSetup(setup.destination, setup.asset);
  if (!checkedSetup.ok) return checkedSetup;
  const parsedAmount = parsePaymentAmount(amountInput.trim());
  if (!parsedAmount.ok) return { ok: false, message: parsedAmount.error.message };
  const requestCheck = createTestnetPaymentRequest(
    checkedSetup.setup.destination,
    parsedAmount.value.value,
    checkedSetup.setup.asset,
  );
  if (!requestCheck.ok) return { ok: false, message: requestCheck.message };

  const now = options.now ?? new Date();
  const id =
    options.id ??
    globalThis.crypto?.randomUUID?.() ??
    `sale-${now.getTime()}-${Math.random().toString(36).slice(2, 10)}`;
  if (!ID_PATTERN.test(id)) return { ok: false, message: "Invalid sale identifier." };

  const sale: CounterSale = Object.freeze({
    id,
    createdAt: now.toISOString(),
    dayKey: localDayKey(now),
    destination: requestCheck.request.destination,
    asset: requestCheck.request.asset,
    amount: parsedAmount.value.value,
    amountStroops: parsedAmount.value.minorUnits.toString(),
    state: "waiting",
    rejectedOperationIds: Object.freeze([]),
    ...(options.watchCheckpoint && OPERATION_ID_PATTERN.test(options.watchCheckpoint)
      ? { watchCheckpoint: options.watchCheckpoint }
      : {}),
  });

  return {
    ok: true,
    sale,
    requestFragment: paymentRequestFragment(requestCheck.request),
  };
}

export function saleRequestFragment(sale: CounterSale): string {
  const checked = createTestnetPaymentRequest(sale.destination, sale.amount, sale.asset);
  if (!checked.ok) throw new Error(checked.message);
  return paymentRequestFragment(checked.request);
}

/**
 * Returns every Horizon operation ID already claimed by any non-cancelled sale.
 * One incoming payment can never be assigned to or complete two sales.
 */
export function claimedOperationIds(
  sales: readonly CounterSale[],
  excludeSaleId?: string,
): Set<string> {
  const claimed = new Set<string>();
  for (const sale of sales) {
    if (sale.id === excludeSaleId || sale.state === "cancelled") continue;
    if (sale.matchedPayment) claimed.add(sale.matchedPayment.operationId);
    if (sale.verification) claimed.add(sale.verification.operationId);
  }
  return claimed;
}

/**
 * Assigns newly observed incoming payments to waiting sales at most 1-to-1.
 *
 * - Never marks a sale `verified` — only `possible_match`.
 * - Two equal sales with one payment match only the first waiting sale; the second stays `waiting`.
 * - A payment operation already claimed by any non-cancelled sale is never reused.
 */
export function assignIncomingPaymentsToSales(
  sales: readonly CounterSale[],
  incomingPayments: readonly IncomingPayment[],
): { readonly sales: CounterSale[]; readonly matchedSaleIds: string[] } {
  if (incomingPayments.length === 0) return { sales: [...sales], matchedSaleIds: [] };

  const claimed = claimedOperationIds(sales);
  const sortedPayments = [...incomingPayments].sort((left, right) => {
    const a = BigInt(left.operationId);
    const b = BigInt(right.operationId);
    return a < b ? -1 : a > b ? 1 : 0;
  });

  // Process oldest waiting sales first so concurrent equal sales fill in order without double-counting.
  const nextSales = [...sales];
  const waitingIndices = nextSales
    .map((sale, index) => ({ sale, index }))
    .filter(({ sale }) => sale.state === "waiting")
    .sort((a, b) => Date.parse(a.sale.createdAt) - Date.parse(b.sale.createdAt));

  const matchedSaleIds: string[] = [];

  for (const payment of sortedPayments) {
    if (claimed.has(payment.operationId)) continue;

    for (const candidate of waitingIndices) {
      const sale = nextSales[candidate.index];
      if (sale.state !== "waiting") continue;
      if (sale.destination !== payment.to) continue;
      if (sale.rejectedOperationIds.includes(payment.operationId)) continue;
      if (
        !matchesAmountAndAsset(payment, {
          asset: toIncomingAsset(sale.asset),
          amount: sale.amount,
        })
      ) {
        continue;
      }

      const matchedPayment: CounterMatchedPayment = Object.freeze({
        operationId: payment.operationId,
        transactionHash: payment.transactionHash,
        from: payment.from,
        to: payment.to,
        amount: payment.amount,
        asset: payment.asset,
        createdAt: payment.createdAt,
      });

      nextSales[candidate.index] = Object.freeze({
        ...sale,
        state: "possible_match",
        matchedPayment,
      });
      claimed.add(payment.operationId);
      matchedSaleIds.push(sale.id);
      break;
    }
  }

  return { sales: nextSales, matchedSaleIds };
}

export function prepareSaleVerification(sale: CounterSale): PreparedTestnetPaymentVerification {
  if (!sale.matchedPayment) {
    return {
      ok: false,
      issues: [{ field: "transactionHash", message: "No possible matching payment is attached to this sale." }],
    };
  }
  const issued = isIssuedRequestAsset(sale.asset);
  return prepareTestnetPaymentVerification({
    transactionHash: sale.matchedPayment.transactionHash,
    source: sale.matchedPayment.from,
    destination: sale.destination,
    amount: sale.amount,
    assetType: issued ? "issued" : "native",
    assetCode: issued ? sale.asset.code : "",
    issuer: issued ? sale.asset.issuer : "",
  });
}

function sameVerifiedAsset(expected: CounterAsset, actual: VerifiedTestnetPaymentEvidence["asset"]): boolean {
  if (expected === "XLM") return actual.type === "native" && actual.code === "XLM";
  return actual.type === "issued" && actual.code === expected.code && actual.issuer === expected.issuer;
}

/**
 * Marks a sale `verified` ONLY from trusted live Horizon evidence produced by `verifyTestnetPayment`.
 */
export function verifySaleWithEvidence(
  sales: readonly CounterSale[],
  saleId: string,
  evidence: VerifiedTestnetPaymentEvidence,
): { ok: true; sales: CounterSale[] } | { ok: false; message: string } {
  if (!isVerifiedTestnetPaymentEvidence(evidence)) {
    return {
      ok: false,
      message: "Verification evidence was not produced by a live Testnet Horizon check.",
    };
  }

  const index = sales.findIndex((item) => item.id === saleId);
  if (index === -1) return { ok: false, message: "Sale was not found." };
  const sale = sales[index];

  if (sale.state === "cancelled") {
    return { ok: false, message: "A cancelled sale cannot be marked verified." };
  }
  if (!sale.matchedPayment) {
    return { ok: false, message: "No possible matching payment is attached to this sale." };
  }
  if (evidence.transactionHash !== sale.matchedPayment.transactionHash) {
    return { ok: false, message: "Verified transaction hash does not match the sale's possible match." };
  }
  if (evidence.operationId !== sale.matchedPayment.operationId) {
    return { ok: false, message: "Verified operation ID does not match the sale's possible match." };
  }
  if (evidence.destination !== sale.destination) {
    return { ok: false, message: "Verified destination does not match the sale's recipient." };
  }
  if (BigInt(evidence.amountStroops) !== BigInt(sale.amountStroops)) {
    return { ok: false, message: "Verified amount does not match the exact sale amount." };
  }
  if (!sameVerifiedAsset(sale.asset, evidence.asset)) {
    return { ok: false, message: "Verified asset does not match the exact sale asset." };
  }
  if (claimedOperationIds(sales, saleId).has(evidence.operationId)) {
    return { ok: false, message: "This payment operation was already claimed by another sale." };
  }

  const verification: CounterVerificationRecord = Object.freeze({
    ledger: evidence.ledger,
    ledgerClosedAt: evidence.ledgerClosedAt,
    verifiedAt: evidence.verifiedAt,
    transactionHash: evidence.transactionHash,
    operationId: evidence.operationId,
  });

  const updated = [...sales];
  updated[index] = Object.freeze({
    ...sale,
    state: "verified",
    verification,
    closedAt: evidence.verifiedAt,
  });
  return { ok: true, sales: updated };
}

export function rejectSaleMatch(sales: readonly CounterSale[], saleId: string): CounterSale[] {
  return sales.map((sale) => {
    if (sale.id !== saleId || sale.state !== "possible_match" || !sale.matchedPayment) return sale;
    const rejected = sale.rejectedOperationIds.includes(sale.matchedPayment.operationId)
      ? sale.rejectedOperationIds
      : Object.freeze([...sale.rejectedOperationIds, sale.matchedPayment.operationId]);
    const next: CounterSale = {
      id: sale.id,
      createdAt: sale.createdAt,
      dayKey: sale.dayKey,
      destination: sale.destination,
      asset: sale.asset,
      amount: sale.amount,
      amountStroops: sale.amountStroops,
      state: "waiting",
      rejectedOperationIds: rejected,
      ...(sale.watchCheckpoint ? { watchCheckpoint: sale.watchCheckpoint } : {}),
    };
    return Object.freeze(next);
  });
}

export function markSaleUnverified(
  sales: readonly CounterSale[],
  saleId: string,
  now = new Date(),
): CounterSale[] {
  const closedAt = now.toISOString();
  return sales.map((sale) => {
    if (sale.id !== saleId || sale.state === "verified" || sale.state === "cancelled") return sale;
    return Object.freeze({
      ...sale,
      state: "unverified" as const,
      closedAt: sale.closedAt ?? closedAt,
    });
  });
}

export function cancelSale(
  sales: readonly CounterSale[],
  saleId: string,
  now = new Date(),
): CounterSale[] {
  const closedAt = now.toISOString();
  return sales.map((sale) => {
    if (sale.id !== saleId || sale.state === "verified" || sale.state === "cancelled") return sale;
    const next: CounterSale = {
      id: sale.id,
      createdAt: sale.createdAt,
      dayKey: sale.dayKey,
      destination: sale.destination,
      asset: sale.asset,
      amount: sale.amount,
      amountStroops: sale.amountStroops,
      state: "cancelled",
      rejectedOperationIds: sale.rejectedOperationIds,
      closedAt,
      ...(sale.watchCheckpoint ? { watchCheckpoint: sale.watchCheckpoint } : {}),
    };
    return Object.freeze(next);
  });
}

export function updateSaleCheckpoint(
  sales: readonly CounterSale[],
  saleId: string,
  checkpoint: string,
): CounterSale[] {
  if (!OPERATION_ID_PATTERN.test(checkpoint)) return [...sales];
  return sales.map((sale) =>
    sale.id === saleId ? Object.freeze({ ...sale, watchCheckpoint: checkpoint }) : sale,
  );
}

function buildBucket(bucketSales: CounterSale[]): DailySummaryBucket {
  const grouped = new Map<string, { asset: CounterAsset; count: number; totalStroops: bigint }>();
  for (const sale of bucketSales) {
    const key = counterAssetKey(sale.asset);
    const existing = grouped.get(key);
    const stroops = BigInt(sale.amountStroops);
    if (existing) {
      existing.count += 1;
      existing.totalStroops += stroops;
    } else {
      grouped.set(key, { asset: sale.asset, count: 1, totalStroops: stroops });
    }
  }
  const totalsByAsset: DailyAssetTotal[] = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([assetKey, entry]) =>
      Object.freeze({
        assetKey,
        asset: entry.asset,
        count: entry.count,
        totalStroops: entry.totalStroops,
        formattedTotal: formatCounterStroops(entry.totalStroops),
      }),
    );

  return Object.freeze({
    count: bucketSales.length,
    sales: bucketSales,
    totalsByAsset,
  });
}

/**
 * Summarizes one calendar day's sales while strictly separating verified, unverified
 * (unverified + possible_match + waiting), and cancelled sales in exact BigInt stroops.
 */
export function summarizeDailySales(
  sales: readonly CounterSale[],
  dayKey: string,
): DailySalesSummary {
  const todaySales = sales.filter((sale) => sale.dayKey === dayKey);
  const verifiedSales = todaySales.filter((sale) => sale.state === "verified");
  const unverifiedSales = todaySales.filter(
    (sale) => sale.state === "unverified" || sale.state === "possible_match" || sale.state === "waiting",
  );
  const cancelledSales = todaySales.filter((sale) => sale.state === "cancelled");

  return Object.freeze({
    dayKey,
    totalSalesCount: todaySales.length,
    verified: buildBucket(verifiedSales),
    unverified: buildBucket(unverifiedSales),
    cancelled: buildBucket(cancelledSales),
  });
}

export function saleStateLabel(state: CounterSaleState): string {
  if (state === "verified") return "Verified";
  if (state === "possible_match") return "Possible match";
  if (state === "waiting") return "Waiting";
  if (state === "unverified") return "Unverified";
  return "Cancelled";
}

export function buildDailySummaryCsv(
  sales: readonly CounterSale[],
  dayKey: string,
): string {
  const summary = summarizeDailySales(sales, dayKey);
  const todaySales = sales
    .filter((sale) => sale.dayKey === dayKey)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  const rows: string[][] = [
    [
      "Date",
      "Created At (UTC)",
      "State",
      "Summary Group",
      "Amount",
      "Asset",
      "Issuer",
      "Recipient",
      "Transaction Hash",
      "Operation ID",
      "Verified At (UTC)",
      "Ledger",
    ],
  ];

  for (const sale of todaySales) {
    const group =
      sale.state === "verified"
        ? "verified"
        : sale.state === "cancelled"
          ? "cancelled"
          : "unverified";
    rows.push([
      sale.dayKey,
      sale.createdAt,
      sale.state,
      group,
      sale.amount,
      counterAssetCode(sale.asset),
      isIssuedRequestAsset(sale.asset) ? sale.asset.issuer : "",
      sale.destination,
      sale.matchedPayment?.transactionHash ?? "",
      sale.matchedPayment?.operationId ?? "",
      sale.verification?.verifiedAt ?? "",
      sale.verification ? String(sale.verification.ledger) : "",
    ]);
  }

  const appendBucketTotals = (label: string, bucket: DailySummaryBucket) => {
    for (const total of bucket.totalsByAsset) {
      rows.push([
        dayKey,
        "",
        label,
        label,
        total.formattedTotal,
        counterAssetCode(total.asset),
        isIssuedRequestAsset(total.asset) ? total.asset.issuer : "",
        `${total.count} sale${total.count === 1 ? "" : "s"}`,
        "",
        "",
        "",
        "",
      ]);
    }
  };

  appendBucketTotals("SUMMARY_VERIFIED", summary.verified);
  appendBucketTotals("SUMMARY_UNVERIFIED", summary.unverified);
  appendBucketTotals("SUMMARY_CANCELLED", summary.cancelled);

  return (
    rows
      .map((row, rowIndex) =>
        row
          .map((cell, colIndex) =>
            rowIndex > 0 && colIndex === 4 && /^\d+(?:\.\d{1,7})?$/.test(cell)
              ? `"${cell}"`
              : csvCell(cell),
          )
          .join(","),
      )
      .join("\r\n") + "\r\n"
  );
}
