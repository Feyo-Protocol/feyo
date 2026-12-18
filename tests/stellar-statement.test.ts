import assert from "node:assert/strict";
import { test } from "node:test";
import {
  amountToStroops, stroopsToAmount, reconcileStatement, statementCsv, csvCell,
  type StatementAsset, type StatementEntry,
} from "../src/lib/stellar/statement";

const xlm: StatementAsset = { type: "native", code: "XLM" };
const issued: StatementAsset = { type: "issued", code: "USDC", issuer: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ" };
const entry = (id: string, asset: StatementAsset, deltaStroops: bigint): StatementEntry => ({
  id, asset, deltaStroops, createdAt: "2026-12-18T10:00:00Z", operation: "account_credited", details: "fixture",
});

test("exact stroop arithmetic is never rounded via floating point", () => {
  assert.equal(amountToStroops("0.0000001"), 1n);
  assert.equal(amountToStroops("0.3"), 3_000_000n);
  assert.equal(amountToStroops("922337203685.4775807"), 9223372036854775807n);
  assert.equal(stroopsToAmount(-1n), "-0.0000001");
  assert.throws(() => amountToStroops("0.00000001"));
  assert.throws(() => amountToStroops("922337203686"));
  assert.throws(() => amountToStroops("1e9"));
});

test("per-asset reconciliation preserves exact issuer identities and exposes mismatches", () => {
  const result = reconcileStatement([
    entry("1", xlm, -100_000_001n), entry("2", issued, 7n),
  ], [
    { asset: xlm, stroops: 200_000_001n }, { asset: issued, stroops: 0n },
  ], [
    { asset: xlm, stroops: 100_000_000n }, { asset: issued, stroops: 7n },
  ], []);
  assert.equal(result.reconciled, true);
  assert.equal(result.positions[0].asset.code, "USDC");
  const mismatch = reconcileStatement([entry("1", xlm, 1n)], [{ asset: xlm, stroops: 5n }], [{ asset: xlm, stroops: 5n }], []);
  assert.equal(mismatch.reconciled, false);
  assert.equal(mismatch.positions[0].differenceStroops, -1n);
});

test("unknown effect means reconciliation is unproven, even when balances add up", () => {
  const result = reconcileStatement([], [{ asset: xlm, stroops: 1n }], [{ asset: xlm, stroops: 1n }], [
    { id: "123", type: "liquidity_pool_trade", reason: "effect type needs explicit accounting" },
  ]);
  assert.equal(result.reconciled, false);
  assert.match(statementCsv(result), /NOT UNDERSTOOD/);
});

test("CSV quote escaping and formula injection protection include whitespace-prefixed formulas", () => {
  for (const text of ["=1+1", "+SUM(A1:A2)", "-1+2", "@cmd", "\t=1", "  =1", "\r=1"]) {
    assert.ok(csvCell(text).startsWith('"\''), text);
  }
  assert.equal(csvCell('hello"world'), '"hello""world"');
  const result = reconcileStatement([{
    ...entry("1", xlm, 1n), details: "=HYPERLINK(\"https://evil.example\")",
  }], [], [], []);
  assert.match(statementCsv(result), /'=HYPERLINK/);
});
