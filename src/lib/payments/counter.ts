import { csvText } from "./csv";
import { parsePaymentAmount } from "./money";
import {
  createTestnetPaymentRequest,
  isIssuedRequestAsset,
  paymentRequestFragment,
  type RequestIssuedAsset,
  type TestnetPaymentRequest,
} from "./request";

export type CounterAsset = "XLM" | RequestIssuedAsset;

export interface CounterConfig {
  readonly recipient: string;
  readonly asset: CounterAsset;
}

export type CounterSaleState =
  | "waiting"
  | "possible_match"
  | "verified"
  | "unverified"
  | "cancelled";

export interface CounterPaymentCandidate {
  readonly operationId: string;
  readonly transactionHash: string;
  readonly source: string;
  readonly destination: string;
  readonly amountStroops: string;
  readonly asset: CounterAsset;
  readonly createdAt: string;
}

export interface CounterSale {
  readonly id: string;
  readonly createdAt: string;
  readonly recipient: string;
  readonly amount: string;
  readonly amountStroops: string;
  readonly asset: CounterAsset;
  readonly state: CounterSaleState;
  readonly candidate?: CounterPaymentCandidate;
  readonly verifiedAt?: string;
  readonly verifiedLedger?: number;
}

export interface CounterState {
  readonly config: CounterConfig | null;
  readonly activeSaleId: string | null;
  readonly sales: readonly CounterSale[];
}

export interface CounterSummaryBucket {
  readonly count: number;
  readonly totalStroops: bigint;
  readonly totalFormatted: string;
}

export interface DailyCounterSummary {
  readonly dateKey: string;
  readonly sales: readonly CounterSale[];
  readonly verified: CounterSummaryBucket;
  readonly unverified: CounterSummaryBucket;
  readonly cancelled: CounterSummaryBucket;
}

export const COUNTER_STORAGE_KEY = "feyo.counter.v1";

export const EMPTY_COUNTER_STATE: CounterState = {
  config: null,
  activeSaleId: null,
  sales: [],
};

const STROOPS_PER_UNIT = BigInt(10_000_000);

export function formatStroops(stroops: bigint): string {
  const negative = stroops < BigInt(0);
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_UNIT;
  const frac = abs % STROOPS_PER_UNIT;
  if (frac === BigInt(0)) return `${negative ? "-" : ""}${whole.toString()}`;
  const fracText = frac.toString().padStart(7, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}.${fracText}`;
}

export function counterAssetsEqual(a: CounterAsset, b: CounterAsset): boolean {
  if (!isIssuedRequestAsset(a) && !isIssuedRequestAsset(b)) return true;
  if (isIssuedRequestAsset(a) && isIssuedRequestAsset(b)) {
    return a.code === b.code && a.issuer === b.issuer;
  }
  return false;
}

export function formatCounterAsset(asset: CounterAsset): string {
  return isIssuedRequestAsset(asset) ? asset.code : "XLM";
}

export function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function buildCounterRequestUrl(
  sale: Pick<CounterSale, "recipient" | "amount" | "asset">,
  origin: string,
): { ok: true; url: string; request: TestnetPaymentRequest } | { ok: false; message: string } {
  const created = createTestnetPaymentRequest(sale.recipient, sale.amount, sale.asset);
  if (!created.ok) return created;
  const fragment = paymentRequestFragment(created.request);
  return {
    ok: true,
    url: `${origin.replace(/\/$/, "")}/app/requests${fragment}`,
    request: created.request,
  };
}

export function createCounterSale(
  config: CounterConfig,
  amountInput: string,
  options: { id?: string; now?: Date } = {},
): { ok: true; sale: CounterSale } | { ok: false; message: string } {
  const checked = createTestnetPaymentRequest(config.recipient, amountInput, config.asset);
  if (!checked.ok) return checked;
  const parsed = parsePaymentAmount(checked.request.amount);
  if (!parsed.ok) return { ok: false, message: parsed.error.message };

  const now = options.now ?? new Date();
  const id =
    options.id ??
    `sale_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  return {
    ok: true,
    sale: {
      id,
      createdAt: now.toISOString(),
      recipient: checked.request.destination,
      amount: checked.request.amount,
      amountStroops: parsed.value.minorUnits.toString(),
      asset: checked.request.asset,
      state: "waiting",
    },
  };
}

/**
 * Matches incoming Testnet payments against waiting sales.
 *
 * Anti-double-counting rule:
 * - Any operationId or transactionHash already claimed by a possible_match or verified sale
 *   is ignored and can never complete a second sale.
 * - One incoming payment can match at most ONE waiting sale (active sale first, then oldest).
 * - Matched sales become `possible_match` only—never `verified`.
 */
export function applyIncomingCounterPayments(
  state: CounterState,
  payments: readonly CounterPaymentCandidate[],
): { state: CounterState; matchedSaleIds: string[] } {
  if (payments.length === 0) return { state, matchedSaleIds: [] };

  const claimedOperationIds = new Set<string>();
  const claimedTxHashes = new Set<string>();

  for (const sale of state.sales) {
    if (
      (sale.state === "possible_match" || sale.state === "verified") &&
      sale.candidate
    ) {
      claimedOperationIds.add(sale.candidate.operationId);
      claimedTxHashes.add(sale.candidate.transactionHash.toLowerCase());
    }
  }

  const nextSales = [...state.sales];
  const matchedSaleIds: string[] = [];

  for (const payment of payments) {
    const txHash = payment.transactionHash.toLowerCase();
    if (claimedOperationIds.has(payment.operationId) || claimedTxHashes.has(txHash)) {
      continue;
    }

    const matchesSale = (sale: CounterSale): boolean =>
      sale.state === "waiting" &&
      sale.recipient === payment.destination &&
      sale.amountStroops === payment.amountStroops &&
      counterAssetsEqual(sale.asset, payment.asset);

    let targetIndex = -1;
    if (state.activeSaleId !== null) {
      const activeIdx = nextSales.findIndex((s) => s.id === state.activeSaleId);
      if (activeIdx !== -1 && matchesSale(nextSales[activeIdx])) {
        targetIndex = activeIdx;
      }
    }
    if (targetIndex === -1) {
      targetIndex = nextSales.findIndex(matchesSale);
    }
    if (targetIndex === -1) continue;

    const target = nextSales[targetIndex];
    nextSales[targetIndex] = {
      ...target,
      state: "possible_match",
      candidate: {
        ...payment,
        transactionHash: txHash,
      },
    };
    claimedOperationIds.add(payment.operationId);
    claimedTxHashes.add(txHash);
    matchedSaleIds.push(target.id);
  }

  if (matchedSaleIds.length === 0) return { state, matchedSaleIds };
  return {
    state: { ...state, sales: nextSales },
    matchedSaleIds,
  };
}

export function markSaleVerified(
  state: CounterState,
  saleId: string,
  evidence: { verifiedAt: string; ledger: number },
): CounterState {
  return {
    ...state,
    sales: state.sales.map((sale) =>
      sale.id === saleId && sale.state === "possible_match"
        ? {
            ...sale,
            state: "verified",
            verifiedAt: evidence.verifiedAt,
            verifiedLedger: evidence.ledger,
          }
        : sale,
    ),
  };
}

export function markSaleUnverified(state: CounterState, saleId: string): CounterState {
  return {
    ...state,
    sales: state.sales.map((sale) =>
      sale.id === saleId && (sale.state === "waiting" || sale.state === "possible_match")
        ? { ...sale, state: "unverified" }
        : sale,
    ),
  };
}

export function cancelSale(state: CounterState, saleId: string): CounterState {
  return {
    ...state,
    activeSaleId: state.activeSaleId === saleId ? null : state.activeSaleId,
    sales: state.sales.map((sale) =>
      sale.id === saleId && sale.state !== "verified"
        ? { ...sale, state: "cancelled" }
        : sale,
    ),
  };
}

export function summarizeDailySales(
  sales: readonly CounterSale[],
  now: Date = new Date(),
): DailyCounterSummary {
  const dateKey = localDateKey(now);
  const todaysSales = sales.filter((sale) => {
    const parsed = new Date(sale.createdAt);
    return !Number.isNaN(parsed.getTime()) && localDateKey(parsed) === dateKey;
  });

  let verifiedCount = 0;
  let verifiedStroops = BigInt(0);
  let unverifiedCount = 0;
  let unverifiedStroops = BigInt(0);
  let cancelledCount = 0;
  let cancelledStroops = BigInt(0);

  for (const sale of todaysSales) {
    const stroops = BigInt(sale.amountStroops);
    if (sale.state === "verified") {
      verifiedCount += 1;
      verifiedStroops += stroops;
    } else if (sale.state === "cancelled") {
      cancelledCount += 1;
      cancelledStroops += stroops;
    } else {
      // waiting, possible_match, unverified are all strictly kept out of verified totals
      unverifiedCount += 1;
      unverifiedStroops += stroops;
    }
  }

  return {
    dateKey,
    sales: todaysSales,
    verified: {
      count: verifiedCount,
      totalStroops: verifiedStroops,
      totalFormatted: formatStroops(verifiedStroops),
    },
    unverified: {
      count: unverifiedCount,
      totalStroops: unverifiedStroops,
      totalFormatted: formatStroops(unverifiedStroops),
    },
    cancelled: {
      count: cancelledCount,
      totalStroops: cancelledStroops,
      totalFormatted: formatStroops(cancelledStroops),
    },
  };
}

export function exportDailySalesCsv(
  sales: readonly CounterSale[],
  now: Date = new Date(),
): string {
  const summary = summarizeDailySales(sales, now);
  const rows: string[][] = [
    ["time", "amount", "asset", "state", "transaction_hash"],
    ...summary.sales.map((sale) => [
      sale.createdAt,
      sale.amount,
      formatCounterAsset(sale.asset),
      sale.state,
      sale.candidate?.transactionHash ?? "",
    ]),
  ];
  return csvText(rows);
}

export function saveCounterState(
  state: CounterState,
  storage: Pick<Storage, "setItem"> = globalThis.localStorage,
): void {
  storage.setItem(COUNTER_STORAGE_KEY, JSON.stringify(state));
}

export function loadCounterState(
  storage: Pick<Storage, "getItem"> = globalThis.localStorage,
): CounterState {
  try {
    const raw = storage.getItem(COUNTER_STORAGE_KEY);
    if (!raw) return EMPTY_COUNTER_STATE;
    const parsed = JSON.parse(raw) as Partial<CounterState>;
    if (!parsed || typeof parsed !== "object") return EMPTY_COUNTER_STATE;
    return {
      config: parsed.config ?? null,
      activeSaleId: typeof parsed.activeSaleId === "string" ? parsed.activeSaleId : null,
      sales: Array.isArray(parsed.sales) ? parsed.sales : [],
    };
  } catch {
    return EMPTY_COUNTER_STATE;
  }
}