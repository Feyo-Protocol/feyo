import type { AccountStatement, StatementAsset } from "./statement";

/**
 * Exact balance-over-time series and two-period comparison for a statement.
 * All totals stay in integer stroops; floating point is used only to place
 * SVG points when drawing.
 */
export interface BalancePoint {
  /** ISO time of the movement, or "" for the opening balance. */
  at: string;
  balanceStroops: bigint;
}

export function assetKey(asset: StatementAsset): string {
  return asset.type === "native" ? "native:XLM" : asset.type === "pool" ? `pool:${asset.poolId}` : `issued:${asset.code}:${asset.issuer}`;
}

/**
 * Opening balance, then the balance after each movement of this asset.
 * The last point is the statement's expected closing balance; when the
 * statement reconciles that equals the observed ledger closing balance.
 */
export function balanceSeries(statement: AccountStatement, asset: StatementAsset): BalancePoint[] {
  const position = statement.positions.find((item) => assetKey(item.asset) === assetKey(asset));
  let balance = position?.openingStroops ?? BigInt(0);
  const points: BalancePoint[] = [{ at: "", balanceStroops: balance }];
  const entries = statement.entries
    .filter((entry) => assetKey(entry.asset) === assetKey(asset))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
  for (const entry of entries) {
    balance += entry.deltaStroops;
    points.push({ at: entry.createdAt, balanceStroops: balance });
  }
  return points;
}

/**
 * SVG path for a step chart: horizontal, then vertical, never smoothed.
 * Only M, H and V commands. Coordinates are rounded for drawing only.
 */
export function stepPath(points: BalancePoint[], width = 640, height = 220, padding = 24): string {
  if (points.length === 0) return "";
  let min = points[0].balanceStroops, max = points[0].balanceStroops;
  for (const point of points) {
    if (point.balanceStroops < min) min = point.balanceStroops;
    if (point.balanceStroops > max) max = point.balanceStroops;
  }
  const range = max - min;
  const innerW = width - padding * 2, innerH = height - padding * 2;
  const x = (i: number) => points.length === 1 ? padding + innerW / 2 : padding + (i / (points.length - 1)) * innerW;
  const y = (value: bigint) => range === BigInt(0)
    ? padding + innerH / 2
    : padding + innerH - (Number(value - min) / Number(range)) * innerH;
  const round = (n: number) => Math.round(n * 100) / 100;
  let path = `M ${round(x(0))} ${round(y(points[0].balanceStroops))}`;
  for (let i = 1; i < points.length; i += 1) {
    path += ` H ${round(x(i))} V ${round(y(points[i].balanceStroops))}`;
  }
  if (points.length === 1) path += ` H ${round(x(0) + innerW / 4)}`;
  return path;
}

export interface PeriodTotals {
  moneyInStroops: bigint;
  moneyOutStroops: bigint;
  /** Network fees, already included in money out. Zero for non-native assets. */
  feesStroops: bigint;
}
export interface PeriodComparison {
  asset: StatementAsset;
  first: PeriodTotals;
  second: PeriodTotals;
  difference: PeriodTotals;
}

function totalsFor(statement: AccountStatement, asset: StatementAsset): PeriodTotals {
  const position = statement.positions.find((item) => assetKey(item.asset) === assetKey(asset));
  let feesStroops = BigInt(0);
  if (asset.type === "native") {
    for (const entry of statement.entries) {
      if (entry.operation === "network_fee" && entry.deltaStroops < BigInt(0)) feesStroops += -entry.deltaStroops;
    }
  }
  return {
    moneyInStroops: position?.creditsStroops ?? BigInt(0),
    moneyOutStroops: position?.debitsStroops ?? BigInt(0),
    feesStroops,
  };
}

/** Money in, money out and fees side by side, with exact differences (second minus first). */
export function compareStatements(first: AccountStatement, second: AccountStatement): PeriodComparison[] {
  const assets = new Map<string, StatementAsset>();
  for (const position of [...first.positions, ...second.positions]) assets.set(assetKey(position.asset), position.asset);
  return [...assets.values()]
    .sort((a, b) => assetKey(a).localeCompare(assetKey(b)))
    .map((asset) => {
      const a = totalsFor(first, asset), b = totalsFor(second, asset);
      return {
        asset, first: a, second: b,
        difference: {
          moneyInStroops: b.moneyInStroops - a.moneyInStroops,
          moneyOutStroops: b.moneyOutStroops - a.moneyOutStroops,
          feesStroops: b.feesStroops - a.feesStroops,
        },
      };
    });
}

/** Inclusive UTC day count of a statement period, for marking unequal lengths. */
export function periodDays(start: string, end: string): number {
  const from = Date.parse(`${start}T00:00:00Z`), until = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(until) || until < from) return 0;
  return Math.round((until - from) / 86_400_000) + 1;
}
