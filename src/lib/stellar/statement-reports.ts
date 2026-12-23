/**
 * Pure, exact-stroop reporting helpers for Account Statements:
 * 1. Step-function balance-over-time series & SVG geometry (zero chart libraries).
 * 2. Two-period side-by-side comparison (money in, money out, fees, and exact differences).
 *
 * All totals use exact BigInt stroops; rounding happens only when mapping values to SVG pixels.
 */
import {
  stroopsToAmount,
  type AccountStatement,
  type StatementAsset,
  type StatementEntry,
  type StatementPosition,
  type StatementReport,
} from "./statement";

export interface BalancePoint {
  readonly index: number;
  readonly kind: "opening" | "entry" | "closing";
  readonly at: string;
  readonly timestampMs: number;
  readonly balanceStroops: bigint;
  readonly deltaStroops: bigint;
  readonly operation: string;
  readonly details: string;
  readonly entryId?: string;
}

export interface BalanceSeries {
  readonly assetKey: string;
  readonly asset: StatementAsset;
  readonly start: string;
  readonly end: string;
  readonly periodStartMs: number;
  readonly periodEndMs: number;
  readonly openingStroops: bigint;
  readonly expectedClosingStroops: bigint;
  readonly actualClosingStroops: bigint;
  readonly differenceStroops: bigint;
  readonly minStroops: bigint;
  readonly maxStroops: bigint;
  readonly entryCount: number;
  readonly reconciled: boolean;
  readonly positionReconciled: boolean;
  readonly unknownEffectsCount: number;
  readonly points: readonly BalancePoint[];
}

export interface ChartCoordinates {
  readonly x: number;
  readonly y: number;
}

export interface ChartMarker {
  readonly pointIndex: number;
  readonly x: number;
  readonly y: number;
  readonly point: BalancePoint;
}

export interface ChartAxisTick {
  readonly y: number;
  readonly label: string;
  readonly stroops: bigint;
}

export interface StepChartGeometry {
  readonly width: number;
  readonly height: number;
  readonly plotLeft: number;
  readonly plotRight: number;
  readonly plotTop: number;
  readonly plotBottom: number;
  /** Strictly orthogonal SVG path using M, H, and V commands (no curves or diagonals). */
  readonly pathData: string;
  /** Optional dashed closing discrepancy step when statement does not reconcile. */
  readonly discrepancyPathData: string | null;
  readonly yTicks: readonly ChartAxisTick[];
  readonly startLabel: string;
  readonly midLabel: string;
  readonly endLabel: string;
  /** Subset of interactive/focusable markers (all points when <= 60; bounded milestones when hundreds). */
  readonly markers: readonly ChartMarker[];
  readonly lastPointCoords: ChartCoordinates;
}

export interface PeriodAssetMetrics {
  readonly assetKey: string;
  readonly asset: StatementAsset;
  readonly moneyInStroops: bigint;
  /** Non-fee debits (outflows excluding network fees). */
  readonly moneyOutStroops: bigint;
  readonly feesStroops: bigint;
  /** Exact net change: moneyIn - moneyOut - fees. */
  readonly netChangeStroops: bigint;
  readonly entryCount: number;
  readonly reconciled: boolean;
}

export interface PeriodComparisonRow {
  readonly assetKey: string;
  readonly asset: StatementAsset;
  readonly periodA: PeriodAssetMetrics;
  readonly periodB: PeriodAssetMetrics;
  /** Exact differences: Period B minus Period A. */
  readonly moneyInDiffStroops: bigint;
  readonly moneyOutDiffStroops: bigint;
  readonly feesDiffStroops: bigint;
  readonly netChangeDiffStroops: bigint;
  readonly entryCountDiff: number;
}

export interface PeriodComparisonResult {
  readonly periodA: {
    readonly start: string;
    readonly end: string;
    readonly days: number;
    readonly reconciled: boolean;
    readonly unknownEffectsCount: number;
    readonly totalEntries: number;
  };
  readonly periodB: {
    readonly start: string;
    readonly end: string;
    readonly days: number;
    readonly reconciled: boolean;
    readonly unknownEffectsCount: number;
    readonly totalEntries: number;
  };
  readonly differentLengths: boolean;
  readonly lengthWarning: string | null;
  readonly rows: readonly PeriodComparisonRow[];
}

const MS_PER_DAY = 86_400_000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function statementAssetKey(asset: StatementAsset): string {
  if (asset.type === "native") return "native:XLM";
  if (asset.type === "pool") return `pool:${asset.poolId}`;
  return `issued:${asset.code}:${asset.issuer}`;
}

export function statementAssetShortLabel(asset: StatementAsset): string {
  if (asset.type === "native") return "XLM";
  if (asset.type === "pool") return `Pool shares (${asset.poolId.slice(0, 8)}…)`;
  return `${asset.code} (${asset.issuer.slice(0, 6)}…${asset.issuer.slice(-6)})`;
}

export function formatSignedStroops(value: bigint): string {
  if (value > BigInt(0)) return `+${stroopsToAmount(value)}`;
  return stroopsToAmount(value);
}

/** Inclusive UTC day count for a valid YYYY-MM-DD range. */
export function periodLengthDays(start: string, end: string): number {
  if (!DATE_PATTERN.test(start) || !DATE_PATTERN.test(end)) {
    throw new Error("Period dates must be valid YYYY-MM-DD strings.");
  }
  const startMs = Date.parse(`${start}T00:00:00.000Z`);
  const endMs = Date.parse(`${end}T00:00:00.000Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    throw new Error("Period end date must be on or after start date.");
  }
  return Math.round((endMs - startMs) / MS_PER_DAY) + 1;
}

/** Computes the immediately preceding equal-length UTC date range before `start..end`. */
export function previousEqualPeriod(start: string, end: string): { start: string; end: string } | null {
  try {
    const days = periodLengthDays(start, end);
    const startMs = Date.parse(`${start}T00:00:00.000Z`);
    const prevEndMs = startMs - MS_PER_DAY;
    const prevStartMs = prevEndMs - (days - 1) * MS_PER_DAY;
    if (!Number.isFinite(prevStartMs) || !Number.isFinite(prevEndMs)) return null;
    return {
      start: new Date(prevStartMs).toISOString().slice(0, 10),
      end: new Date(prevEndMs).toISOString().slice(0, 10),
    };
  } catch {
    return null;
  }
}

/**
 * Builds the exact step-function balance series for a single asset from a StatementReport.
 *
 * Invariant: `points[points.length - 1].balanceStroops === position.actualClosingStroops`.
 * If the statement does not reconcile, `reconciled` is `false` and `differenceStroops` is exposed.
 */
export function buildBalanceSeries(
  report: StatementReport,
  assetKey: string,
): BalanceSeries | null {
  const position = report.statement.positions.find(
    (item) => statementAssetKey(item.asset) === assetKey,
  );
  if (!position) return null;

  const periodStartIso = `${report.start}T00:00:00.000Z`;
  const periodStartMs = Date.parse(periodStartIso);
  const periodEndExclusiveMs = Date.parse(`${report.end}T00:00:00.000Z`) + MS_PER_DAY;
  const periodEndMs = Math.max(periodStartMs + 1, periodEndExclusiveMs);
  const periodEndIso = new Date(periodEndMs).toISOString();

  const matchingEntries: StatementEntry[] = report.statement.entries
    .filter((entry) => statementAssetKey(entry.asset) === assetKey)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));

  const points: BalancePoint[] = [];
  let running = position.openingStroops;
  let minStroops = running;
  let maxStroops = running;

  points.push({
    index: 0,
    kind: "opening",
    at: periodStartIso,
    timestampMs: periodStartMs,
    balanceStroops: running,
    deltaStroops: BigInt(0),
    operation: "opening_balance",
    details: "Opening balance at period start",
  });

  for (const entry of matchingEntries) {
    running += entry.deltaStroops;
    if (running < minStroops) minStroops = running;
    if (running > maxStroops) maxStroops = running;
    const rawMs = Date.parse(entry.createdAt);
    const clampedMs = Number.isFinite(rawMs)
      ? Math.min(Math.max(rawMs, periodStartMs), periodEndMs)
      : periodStartMs;
    points.push({
      index: points.length,
      kind: "entry",
      at: entry.createdAt,
      timestampMs: clampedMs,
      balanceStroops: running,
      deltaStroops: entry.deltaStroops,
      operation: entry.operation,
      details: entry.details,
      entryId: entry.id,
    });
  }

  // Final point ALWAYS equals the statement's observed ledger closing balance.
  const closingStroops = position.actualClosingStroops;
  if (closingStroops < minStroops) minStroops = closingStroops;
  if (closingStroops > maxStroops) maxStroops = closingStroops;

  points.push({
    index: points.length,
    kind: "closing",
    at: periodEndIso,
    timestampMs: periodEndMs,
    balanceStroops: closingStroops,
    deltaStroops: position.differenceStroops,
    operation: "closing_balance",
    details:
      position.differenceStroops === BigInt(0)
        ? "Closing balance at period end"
        : `Closing ledger balance (reconciliation difference: ${formatSignedStroops(position.differenceStroops)})`,
  });

  return {
    assetKey,
    asset: position.asset,
    start: report.start,
    end: report.end,
    periodStartMs,
    periodEndMs,
    openingStroops: position.openingStroops,
    expectedClosingStroops: position.expectedClosingStroops,
    actualClosingStroops: position.actualClosingStroops,
    differenceStroops: position.differenceStroops,
    minStroops,
    maxStroops,
    entryCount: matchingEntries.length,
    reconciled: report.statement.reconciled && position.reconciled,
    positionReconciled: position.reconciled,
    unknownEffectsCount: report.statement.unknownEffects.length,
    points,
  };
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

/** BigInt-safe normalization to [0, 1] without floating-point overflow on 64-bit stroops. */
function normalizeBigInt(value: bigint, min: bigint, max: bigint): number {
  const span = max - min;
  if (span <= BigInt(0)) return 0.5;
  const scaled = ((value - min) * BigInt(10_000)) / span;
  return Number(scaled) / 10_000;
}

function formatAxisLabel(stroops: bigint): string {
  const full = stroopsToAmount(stroops);
  const [whole, frac] = full.split(".");
  if (!frac) return whole;
  const trimmed = frac.replace(/0+$/, "");
  if (trimmed.length === 0) return whole;
  if (trimmed.length <= 4) return `${whole}.${trimmed}`;
  return `${whole}.${trimmed.slice(0, 4)}…`;
}

/**
 * Generates strictly stepped SVG geometry (only M, H, V commands — never smooth curves or diagonals).
 * Handles 0 entries (flat step), 1 entry, and hundreds/thousands of entries cleanly by preserving
 * exact pixel-bucket min/max envelopes for the SVG path and bounding interactive markers.
 */
export function buildStepChartGeometry(
  series: BalanceSeries,
  options: { width?: number; height?: number; maxInteractiveMarkers?: number } = {},
): StepChartGeometry {
  const width = options.width ?? 640;
  const height = options.height ?? 240;
  const maxInteractiveMarkers = options.maxInteractiveMarkers ?? 48;

  const plotLeft = 86;
  const plotRight = width - 18;
  const plotTop = 18;
  const plotBottom = height - 38;
  const plotWidth = Math.max(1, plotRight - plotLeft);
  const plotHeight = Math.max(1, plotBottom - plotTop);

  // Add subtle vertical headroom so the flat or extreme lines never clip against borders.
  let domainMin = series.minStroops;
  let domainMax = series.maxStroops;
  if (domainMin === domainMax) {
    const pad = domainMax === BigInt(0) ? BigInt(10_000_000) : (domainMax < BigInt(0) ? -domainMax : domainMax) / BigInt(10) || BigInt(1);
    domainMin = domainMin - pad;
    domainMax = domainMax + pad;
  } else {
    const span = domainMax - domainMin;
    const pad = span / BigInt(12) || BigInt(1);
    domainMin = domainMin - pad;
    domainMax = domainMax + pad;
  }

  const timeSpan = Math.max(1, series.periodEndMs - series.periodStartMs);
  const xFor = (ms: number): number => {
    const ratio = Math.min(1, Math.max(0, (ms - series.periodStartMs) / timeSpan));
    return roundCoord(plotLeft + ratio * plotWidth);
  };
  const yFor = (stroops: bigint): number => {
    const ratio = normalizeBigInt(stroops, domainMin, domainMax);
    return roundCoord(plotBottom - ratio * plotHeight);
  };

  // Separate the main running balance points from any unreconciled closing discrepancy jump.
  const hasDiscrepancy = series.differenceStroops !== BigInt(0);
  const closingPoint = series.points[series.points.length - 1];
  const runningPoints = hasDiscrepancy ? series.points.slice(0, -1) : series.points;

  // Build orthogonal step path (M x0 y0, then H x_i V y_i) with pixel-bucket envelope compression
  // when there are hundreds of entries so rendering stays crisp and fast without losing any peaks.
  const segments: string[] = [];
  const startCoord = { x: xFor(runningPoints[0].timestampMs), y: yFor(runningPoints[0].balanceStroops) };
  segments.push(`M${startCoord.x} ${startCoord.y}`);

  let prevX = startCoord.x;
  let prevY = startCoord.y;

  if (runningPoints.length <= 250) {
    for (let i = 1; i < runningPoints.length; i += 1) {
      const pt = runningPoints[i];
      const nx = xFor(pt.timestampMs);
      const ny = yFor(pt.balanceStroops);
      if (nx !== prevX) segments.push(`H${nx}`);
      if (ny !== prevY) segments.push(`V${ny}`);
      prevX = nx;
      prevY = ny;
    }
  } else {
    // Group consecutive points that map to the same rounded pixel column and emit exact orthogonal H/V envelope.
    let i = 1;
    while (i < runningPoints.length) {
      const colX = Math.round(xFor(runningPoints[i].timestampMs));
      let minY = yFor(runningPoints[i].balanceStroops);
      let maxY = minY;
      let lastY = minY;
      let j = i + 1;
      while (j < runningPoints.length && Math.round(xFor(runningPoints[j].timestampMs)) === colX) {
        const py = yFor(runningPoints[j].balanceStroops);
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        lastY = py;
        j += 1;
      }
      if (colX !== prevX) segments.push(`H${colX}`);
      if (minY !== prevY) segments.push(`V${minY}`);
      if (maxY !== minY) segments.push(`V${maxY}`);
      if (lastY !== maxY) segments.push(`V${lastY}`);
      prevX = colX;
      prevY = lastY;
      i = j;
    }
  }

  // If reconciled, ensure the path reaches plotRight at closing balance. If unreconciled, extend
  // the running path horizontally to plotRight and draw the vertical discrepancy jump separately.
  const endX = xFor(closingPoint.timestampMs);
  const actualCloseY = yFor(closingPoint.balanceStroops);
  let discrepancyPathData: string | null = null;

  if (hasDiscrepancy) {
    if (endX !== prevX) segments.push(`H${endX}`);
    discrepancyPathData = `M${endX} ${prevY}V${actualCloseY}`;
  } else {
    if (endX !== prevX) segments.push(`H${endX}`);
    if (actualCloseY !== prevY) segments.push(`V${actualCloseY}`);
  }

  // Select interactive markers: keep all points when small, or representative milestones when hundreds.
  const chosenIndices = new Set<number>([0, series.points.length - 1]);
  if (series.points.length <= maxInteractiveMarkers) {
    for (let i = 0; i < series.points.length; i += 1) chosenIndices.add(i);
  } else {
    // Always include the exact min and max points plus evenly spaced milestones.
    let minIdx = 0;
    let maxIdx = 0;
    for (let i = 1; i < series.points.length; i += 1) {
      if (series.points[i].balanceStroops < series.points[minIdx].balanceStroops) minIdx = i;
      if (series.points[i].balanceStroops > series.points[maxIdx].balanceStroops) maxIdx = i;
    }
    chosenIndices.add(minIdx);
    chosenIndices.add(maxIdx);
    const step = (series.points.length - 1) / (maxInteractiveMarkers - 1);
    for (let k = 0; k < maxInteractiveMarkers; k += 1) {
      chosenIndices.add(Math.min(series.points.length - 1, Math.round(k * step)));
    }
  }

  const markers: ChartMarker[] = [...chosenIndices]
    .sort((a, b) => a - b)
    .map((pointIndex) => {
      const point = series.points[pointIndex];
      return {
        pointIndex,
        x: xFor(point.timestampMs),
        y: yFor(point.balanceStroops),
        point,
      };
    });

  const midStroops = domainMin + (domainMax - domainMin) / BigInt(2);
  const yTicks: ChartAxisTick[] = [
    { y: plotTop, stroops: domainMax, label: formatAxisLabel(domainMax) },
    { y: roundCoord((plotTop + plotBottom) / 2), stroops: midStroops, label: formatAxisLabel(midStroops) },
    { y: plotBottom, stroops: domainMin, label: formatAxisLabel(domainMin) },
  ];

  const midDateMs = Math.round((series.periodStartMs + series.periodEndMs) / 2);
  const midLabel = new Date(midDateMs).toISOString().slice(0, 10);

  return {
    width,
    height,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    pathData: segments.join(""),
    discrepancyPathData,
    yTicks,
    startLabel: series.start,
    midLabel,
    endLabel: series.end,
    markers,
    lastPointCoords: { x: endX, y: actualCloseY },
  };
}

/**
 * Summarizes money in, money out (excluding fees), and network fees for one asset in one statement
 * using exact BigInt stroops.
 */
export function summarizeStatementAsset(
  statement: AccountStatement,
  asset: StatementAsset,
): PeriodAssetMetrics {
  const targetKey = statementAssetKey(asset);
  const position: StatementPosition | undefined = statement.positions.find(
    (item) => statementAssetKey(item.asset) === targetKey,
  );
  let moneyInStroops = BigInt(0);
  let moneyOutStroops = BigInt(0);
  let feesStroops = BigInt(0);
  let entryCount = 0;

  for (const entry of statement.entries) {
    if (statementAssetKey(entry.asset) !== targetKey) continue;
    entryCount += 1;
    if (entry.deltaStroops > BigInt(0)) {
      moneyInStroops += entry.deltaStroops;
    } else if (entry.deltaStroops < BigInt(0)) {
      const abs = -entry.deltaStroops;
      if (entry.operation === "network_fee") feesStroops += abs;
      else moneyOutStroops += abs;
    }
  }

  return {
    assetKey: targetKey,
    asset,
    moneyInStroops,
    moneyOutStroops,
    feesStroops,
    netChangeStroops: moneyInStroops - moneyOutStroops - feesStroops,
    entryCount,
    reconciled: statement.reconciled && (position ? position.reconciled : true),
  };
}

/**
 * Compares two StatementReports side by side (Period B minus Period A) across every asset present
 * in either period, preserving exact BigInt stroops and clearly flagging different period lengths.
 */
export function compareStatementPeriods(
  reportA: StatementReport,
  reportB: StatementReport,
): PeriodComparisonResult {
  const daysA = periodLengthDays(reportA.start, reportA.end);
  const daysB = periodLengthDays(reportB.start, reportB.end);
  const differentLengths = daysA !== daysB;
  const lengthWarning = differentLengths
    ? `Different period lengths: Period A covers ${daysA} day${daysA === 1 ? "" : "s"} (${reportA.start} to ${reportA.end}) and Period B covers ${daysB} day${daysB === 1 ? "" : "s"} (${reportB.start} to ${reportB.end}). Totals are raw period totals, not daily averages.`
    : null;

  const assetMap = new Map<string, StatementAsset>();
  for (const pos of [...reportA.statement.positions, ...reportB.statement.positions]) {
    assetMap.set(statementAssetKey(pos.asset), pos.asset);
  }
  for (const entry of [...reportA.statement.entries, ...reportB.statement.entries]) {
    assetMap.set(statementAssetKey(entry.asset), entry.asset);
  }

  const rows: PeriodComparisonRow[] = [...assetMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([assetKey, asset]) => {
      const periodA = summarizeStatementAsset(reportA.statement, asset);
      const periodB = summarizeStatementAsset(reportB.statement, asset);
      return {
        assetKey,
        asset,
        periodA,
        periodB,
        moneyInDiffStroops: periodB.moneyInStroops - periodA.moneyInStroops,
        moneyOutDiffStroops: periodB.moneyOutStroops - periodA.moneyOutStroops,
        feesDiffStroops: periodB.feesStroops - periodA.feesStroops,
        netChangeDiffStroops: periodB.netChangeStroops - periodA.netChangeStroops,
        entryCountDiff: periodB.entryCount - periodA.entryCount,
      };
    });

  return {
    periodA: {
      start: reportA.start,
      end: reportA.end,
      days: daysA,
      reconciled: reportA.statement.reconciled,
      unknownEffectsCount: reportA.statement.unknownEffects.length,
      totalEntries: reportA.statement.entries.length,
    },
    periodB: {
      start: reportB.start,
      end: reportB.end,
      days: daysB,
      reconciled: reportB.statement.reconciled,
      unknownEffectsCount: reportB.statement.unknownEffects.length,
      totalEntries: reportB.statement.entries.length,
    },
    differentLengths,
    lengthWarning,
    rows,
  };
}
