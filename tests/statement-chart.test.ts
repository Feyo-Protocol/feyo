import assert from "node:assert/strict";
import { test } from "node:test";
import { balanceSeries, compareStatements, periodDays, stepPath } from "../src/lib/stellar/statement-chart";
import { reconcileStatement, type StatementAsset, type StatementEntry } from "../src/lib/stellar/statement";

const xlm: StatementAsset = { type: "native", code: "XLM" };
const entry = (id: string, delta: bigint, operation = "account_credited", at = "2026-12-18T10:00:00Z"): StatementEntry => ({
  id, asset: xlm, deltaStroops: delta, createdAt: at, operation, details: "fixture",
});

test("the last chart point equals the statement closing balance", () => {
  const statement = reconcileStatement(
    [entry("2", -BigInt(30_000_000), "account_debited", "2026-12-18T11:00:00Z"),
     entry("1", BigInt(100_000_000)),
     entry("3", -BigInt(100), "network_fee", "2026-12-18T12:00:00Z")],
    [{ asset: xlm, stroops: BigInt(50_000_000) }],
    [{ asset: xlm, stroops: BigInt(119_999_900) }],
    [],
  );
  assert.equal(statement.reconciled, true);
  const points = balanceSeries(statement, xlm);
  assert.deepEqual(points.map((p) => p.balanceStroops),
    [BigInt(50_000_000), BigInt(150_000_000), BigInt(120_000_000), BigInt(119_999_900)]);
  assert.equal(points[points.length - 1].balanceStroops, statement.positions[0].actualClosingStroops);
});

test("empty, single and hundreds of movements all produce a step path", () => {
  const empty = reconcileStatement([], [{ asset: xlm, stroops: BigInt(5) }], [{ asset: xlm, stroops: BigInt(5) }], []);
  assert.equal(balanceSeries(empty, xlm).length, 1);
  assert.match(stepPath(balanceSeries(empty, xlm)), /^M [\d.]+ [\d.]+ H [\d.]+$/);

  const one = reconcileStatement([entry("1", BigInt(7))], [{ asset: xlm, stroops: BigInt(5) }], [{ asset: xlm, stroops: BigInt(12) }], []);
  assert.equal(balanceSeries(one, xlm).length, 2);

  const many = reconcileStatement(
    Array.from({ length: 500 }, (_, i) => entry(String(i), BigInt(i % 2 ? -1 : 3), "account_credited",
      `2026-12-18T10:${String(i % 60).padStart(2, "0")}:00Z`)),
    [{ asset: xlm, stroops: BigInt(1000) }], [{ asset: xlm, stroops: BigInt(1500) }], [],
  );
  const points = balanceSeries(many, xlm);
  assert.equal(points.length, 501);
  const path = stepPath(points);
  assert.ok(!/[CQASTZL]/.test(path), "no smooth or diagonal commands");
  assert.equal((path.match(/ H /g) ?? []).length, 500);
  assert.equal((path.match(/ V /g) ?? []).length, 500);
});

test("period comparison is exact, includes fees and marks unequal lengths", () => {
  const first = reconcileStatement(
    [entry("1", BigInt(100_000_000)), entry("2", -BigInt(100), "network_fee")],
    [{ asset: xlm, stroops: BigInt(0) }], [{ asset: xlm, stroops: BigInt(99_999_900) }], [],
  );
  const second = reconcileStatement(
    [entry("3", BigInt(40_000_000)), entry("4", -BigInt(10_000_000), "account_debited"), entry("5", -BigInt(200), "network_fee")],
    [{ asset: xlm, stroops: BigInt(99_999_900) }], [{ asset: xlm, stroops: BigInt(129_999_700) }], [],
  );
  const [row] = compareStatements(first, second);
  assert.equal(row.first.moneyInStroops, BigInt(100_000_000));
  assert.equal(row.second.moneyOutStroops, BigInt(10_000_200));
  assert.equal(row.first.feesStroops, BigInt(100));
  assert.equal(row.difference.moneyInStroops, BigInt(-60_000_000));
  assert.equal(row.difference.feesStroops, BigInt(100));
  assert.equal(periodDays("2026-12-01", "2026-12-31"), 31);
  assert.equal(periodDays("2026-12-01", "2026-12-01"), 1);
  assert.notEqual(periodDays("2026-12-01", "2026-12-31"), periodDays("2026-11-01", "2026-11-30"));
});
