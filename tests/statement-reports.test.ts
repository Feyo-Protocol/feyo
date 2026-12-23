import assert from "node:assert/strict";
import { test } from "node:test";
import {
  amountToStroops,
  reconcileStatement,
  stroopsToAmount,
  type StatementAsset,
  type StatementEntry,
  type StatementReport,
} from "../src/lib/stellar/statement";
import {
  buildBalanceSeries,
  buildStepChartGeometry,
  compareStatementPeriods,
  formatSignedStroops,
  periodLengthDays,
  previousEqualPeriod,
  statementAssetKey,
} from "../src/lib/stellar/statement-reports";

const xlm: StatementAsset = { type: "native", code: "XLM" };
const usdc: StatementAsset = {
  type: "issued",
  code: "USDC",
  issuer: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
};

function makeReport(
  start: string,
  end: string,
  entries: StatementEntry[],
  openingBalances: { asset: StatementAsset; stroops: bigint }[],
  closingBalances: { asset: StatementAsset; stroops: bigint }[],
  unknownEffects: { id: string; type: string; reason: string }[] = [],
): StatementReport {
  return {
    start,
    end,
    snapshotLedger: "5000",
    snapshotAt: `${end}T23:59:59Z`,
    statement: reconcileStatement(entries, openingBalances, closingBalances, unknownEffects),
  };
}

test("last point of balance series always equals the statement closing balance and uses strictly stepped SVG paths", () => {
  const entries: StatementEntry[] = [
    {
      id: "1:0",
      createdAt: "2026-12-10T08:00:00Z",
      operation: "account_credited",
      asset: xlm,
      deltaStroops: amountToStroops("15.2500001"),
      details: "incoming payment",
    },
    {
      id: "2:0",
      createdAt: "2026-12-11T14:30:00Z",
      operation: "account_debited",
      asset: xlm,
      deltaStroops: -amountToStroops("4.1000000"),
      details: "outgoing payment",
    },
    {
      id: "3:0",
      createdAt: "2026-12-11T14:30:00Z",
      operation: "network_fee",
      asset: xlm,
      deltaStroops: -BigInt("100"),
      details: "Charged transaction fee",
    },
  ];
  const opening = amountToStroops("10");
  const closing = opening + amountToStroops("15.2500001") - amountToStroops("4.1000000") - BigInt("100");
  const report = makeReport(
    "2026-12-10",
    "2026-12-12",
    entries,
    [{ asset: xlm, stroops: opening }],
    [{ asset: xlm, stroops: closing }],
  );
  assert.equal(report.statement.reconciled, true);

  const series = buildBalanceSeries(report, statementAssetKey(xlm));
  assert.ok(series);
  assert.equal(series.reconciled, true);
  assert.equal(series.points[0].balanceStroops, opening);
  assert.equal(series.points[series.points.length - 1].balanceStroops, report.statement.positions[0].actualClosingStroops);
  assert.equal(series.points[series.points.length - 1].balanceStroops, closing);

  const geom = buildStepChartGeometry(series);
  // Path MUST use only M, H, and V commands (strictly orthogonal steps, never smooth curves or diagonals).
  assert.match(geom.pathData, /^M[0-9.]+ [0-9.]+(?:[HV][0-9.]+)+$/);
  assert.equal(geom.discrepancyPathData, null);
  assert.equal(geom.markers[geom.markers.length - 1].point.balanceStroops, closing);
});

test("empty period, single payment and hundreds of payments all build valid step geometry and exact closing parity", () => {
  // 1. Empty period (0 entries)
  const emptyReport = makeReport(
    "2026-12-01",
    "2026-12-07",
    [],
    [{ asset: xlm, stroops: amountToStroops("25") }],
    [{ asset: xlm, stroops: amountToStroops("25") }],
  );
  const emptySeries = buildBalanceSeries(emptyReport, "native:XLM")!;
  assert.equal(emptySeries.entryCount, 0);
  assert.equal(emptySeries.points.length, 2);
  assert.equal(emptySeries.points[emptySeries.points.length - 1].balanceStroops, amountToStroops("25"));
  const emptyGeom = buildStepChartGeometry(emptySeries);
  assert.match(emptyGeom.pathData, /^M[0-9.]+ [0-9.]+H[0-9.]+$/);
  assert.equal(emptyGeom.markers.length, 2);

  // 2. Single payment
  const oneReport = makeReport(
    "2026-12-08",
    "2026-12-08",
    [
      {
        id: "one:0",
        createdAt: "2026-12-08T12:00:00Z",
        operation: "account_credited",
        asset: xlm,
        deltaStroops: amountToStroops("7.5"),
        details: "credit",
      },
    ],
    [{ asset: xlm, stroops: amountToStroops("10") }],
    [{ asset: xlm, stroops: amountToStroops("17.5") }],
  );
  const oneSeries = buildBalanceSeries(oneReport, "native:XLM")!;
  assert.equal(oneSeries.entryCount, 1);
  assert.equal(oneSeries.points[oneSeries.points.length - 1].balanceStroops, amountToStroops("17.5"));
  const oneGeom = buildStepChartGeometry(oneSeries);
  assert.match(oneGeom.pathData, /^M[0-9.]+ [0-9.]+(?:[HV][0-9.]+)+$/);
  assert.equal(oneGeom.markers.length, 3);

  // 3. Hundreds of payments (450 entries across 10 days)
  const startMs = Date.parse("2026-12-01T00:00:00Z");
  const manyEntries: StatementEntry[] = [];
  let running = amountToStroops("100");
  for (let i = 0; i < 450; i += 1) {
    const delta = i % 3 === 0 ? -BigInt("1500000") : BigInt("2000001");
    running += delta;
    manyEntries.push({
      id: `many-${String(i).padStart(4, "0")}`,
      createdAt: new Date(startMs + i * 1_800_000).toISOString(),
      operation: delta > BigInt(0) ? "account_credited" : "account_debited",
      asset: xlm,
      deltaStroops: delta,
      details: "batch fixture",
    });
  }
  const manyReport = makeReport(
    "2026-12-01",
    "2026-12-10",
    manyEntries,
    [{ asset: xlm, stroops: amountToStroops("100") }],
    [{ asset: xlm, stroops: running }],
  );
  assert.equal(manyReport.statement.reconciled, true);
  const manySeries = buildBalanceSeries(manyReport, "native:XLM")!;
  assert.equal(manySeries.entryCount, 450);
  assert.equal(manySeries.points.length, 452);
  assert.equal(manySeries.points[manySeries.points.length - 1].balanceStroops, running);

  const manyGeom = buildStepChartGeometry(manySeries);
  assert.match(manyGeom.pathData, /^M[0-9.]+ [0-9.]+(?:[HV][0-9.]+)+$/);
  // Interactive markers are bounded while preserving opening, min, max, and exact closing point.
  assert.ok(manyGeom.markers.length <= 52, `Expected bounded markers, got ${manyGeom.markers.length}`);
  assert.equal(manyGeom.markers[0].point.balanceStroops, amountToStroops("100"));
  assert.equal(manyGeom.markers[manyGeom.markers.length - 1].point.balanceStroops, running);
});

test("unreconciled statement surfaces mismatch and unknown effects while last point matches observed closing", () => {
  const report = makeReport(
    "2026-12-15",
    "2026-12-16",
    [
      {
        id: "u1",
        createdAt: "2026-12-15T10:00:00Z",
        operation: "account_credited",
        asset: xlm,
        deltaStroops: amountToStroops("5"),
        details: "credit",
      },
    ],
    [{ asset: xlm, stroops: amountToStroops("10") }],
    [{ asset: xlm, stroops: amountToStroops("14") }], // Expected 15, actual 14 -> diff -1
    [{ id: "unk-1", type: "future_effect", reason: "Effect type not understood" }],
  );
  assert.equal(report.statement.reconciled, false);

  const series = buildBalanceSeries(report, "native:XLM")!;
  assert.equal(series.reconciled, false);
  assert.equal(series.expectedClosingStroops, amountToStroops("15"));
  assert.equal(series.actualClosingStroops, amountToStroops("14"));
  assert.equal(series.differenceStroops, -amountToStroops("1"));
  assert.equal(series.unknownEffectsCount, 1);
  assert.equal(series.points[series.points.length - 1].balanceStroops, amountToStroops("14"));

  const geom = buildStepChartGeometry(series);
  assert.ok(geom.discrepancyPathData !== null);
  assert.match(geom.discrepancyPathData!, /^M[0-9.]+ [0-9.]+V[0-9.]+$/);
});

test("two-period comparison computes exact BigInt totals, fees, differences, empty periods and flags different lengths", () => {
  const periodA = makeReport(
    "2026-12-01",
    "2026-12-07", // 7 days
    [
      {
        id: "a1",
        createdAt: "2026-12-02T10:00:00Z",
        operation: "account_credited",
        asset: xlm,
        deltaStroops: amountToStroops("20.0000001"),
        details: "in",
      },
      {
        id: "a2",
        createdAt: "2026-12-03T10:00:00Z",
        operation: "account_debited",
        asset: xlm,
        deltaStroops: -amountToStroops("5.0000000"),
        details: "out",
      },
      {
        id: "a3",
        createdAt: "2026-12-03T10:00:00Z",
        operation: "network_fee",
        asset: xlm,
        deltaStroops: -BigInt("100"),
        details: "fee",
      },
    ],
    [{ asset: xlm, stroops: amountToStroops("10") }],
    [{ asset: xlm, stroops: amountToStroops("24.9999901") }],
  );

  const periodB = makeReport(
    "2026-12-08",
    "2026-12-21", // 14 days (different length!)
    [
      {
        id: "b1",
        createdAt: "2026-12-10T10:00:00Z",
        operation: "account_credited",
        asset: xlm,
        deltaStroops: amountToStroops("35.0000003"),
        details: "in",
      },
      {
        id: "b2",
        createdAt: "2026-12-11T10:00:00Z",
        operation: "network_fee",
        asset: xlm,
        deltaStroops: -BigInt("300"),
        details: "fee",
      },
      {
        id: "b3",
        createdAt: "2026-12-12T10:00:00Z",
        operation: "account_credited",
        asset: usdc,
        deltaStroops: amountToStroops("12.5"),
        details: "usdc credit",
      },
    ],
    [
      { asset: xlm, stroops: amountToStroops("24.9999901") },
      { asset: usdc, stroops: BigInt(0) },
    ],
    [
      { asset: xlm, stroops: amountToStroops("59.9999604") },
      { asset: usdc, stroops: amountToStroops("12.5") },
    ],
  );

  const compared = compareStatementPeriods(periodA, periodB);
  assert.equal(compared.periodA.days, 7);
  assert.equal(compared.periodB.days, 14);
  assert.equal(compared.differentLengths, true);
  assert.ok(compared.lengthWarning && compared.lengthWarning.includes("7 days") && compared.lengthWarning.includes("14 days"));

  const xlmRow = compared.rows.find((row) => row.assetKey === "native:XLM")!;
  assert.equal(stroopsToAmount(xlmRow.periodA.moneyInStroops), "20.0000001");
  assert.equal(stroopsToAmount(xlmRow.periodA.moneyOutStroops), "5.0000000");
  assert.equal(stroopsToAmount(xlmRow.periodA.feesStroops), "0.0000100");
  assert.equal(stroopsToAmount(xlmRow.periodB.moneyInStroops), "35.0000003");
  assert.equal(stroopsToAmount(xlmRow.periodB.moneyOutStroops), "0.0000000");
  assert.equal(stroopsToAmount(xlmRow.periodB.feesStroops), "0.0000300");

  assert.equal(formatSignedStroops(xlmRow.moneyInDiffStroops), "+15.0000002");
  assert.equal(formatSignedStroops(xlmRow.moneyOutDiffStroops), "-5.0000000");
  assert.equal(formatSignedStroops(xlmRow.feesDiffStroops), "+0.0000200");

  // Issued asset absent in Period A defaults cleanly to zero.
  const usdcRow = compared.rows.find((row) => row.assetKey === statementAssetKey(usdc))!;
  assert.equal(usdcRow.periodA.moneyInStroops, BigInt(0));
  assert.equal(usdcRow.periodB.moneyInStroops, amountToStroops("12.5"));
  assert.equal(formatSignedStroops(usdcRow.moneyInDiffStroops), "+12.5000000");

  // Equal-length periods have differentLengths === false.
  assert.equal(periodLengthDays("2026-12-01", "2026-12-07"), 7);
  assert.deepEqual(previousEqualPeriod("2026-12-08", "2026-12-14"), {
    start: "2026-12-01",
    end: "2026-12-07",
  });
  const equalCompare = compareStatementPeriods(periodA, periodA);
  assert.equal(equalCompare.differentLengths, false);
  assert.equal(equalCompare.lengthWarning, null);
});
