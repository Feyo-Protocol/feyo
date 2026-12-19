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
  assert.equal(amountToStroops("0.0000001"), BigInt("1"));
  assert.equal(amountToStroops("0.3"), BigInt("3000000"));
  assert.equal(amountToStroops("922337203685.4775807"), BigInt("9223372036854775807"));
  assert.equal(stroopsToAmount(-BigInt("1")), "-0.0000001");
  assert.throws(() => amountToStroops("0.00000001"));
  assert.throws(() => amountToStroops("922337203686"));
  assert.throws(() => amountToStroops("1e9"));
});

test("per-asset reconciliation preserves exact issuer identities and exposes mismatches", () => {
  const result = reconcileStatement([
    entry("1", xlm, -BigInt("100000001")), entry("2", issued, BigInt("7")),
  ], [
    { asset: xlm, stroops: BigInt("200000001") }, { asset: issued, stroops: BigInt("0") },
  ], [
    { asset: xlm, stroops: BigInt("100000000") }, { asset: issued, stroops: BigInt("7") },
  ], []);
  assert.equal(result.reconciled, true);
  assert.equal(result.positions[0].asset.code, "USDC");
  const mismatch = reconcileStatement([entry("1", xlm, BigInt("1"))], [{ asset: xlm, stroops: BigInt("5") }], [{ asset: xlm, stroops: BigInt("5") }], []);
  assert.equal(mismatch.reconciled, false);
  assert.equal(mismatch.positions[0].differenceStroops, -BigInt("1"));
});

test("unknown effect means reconciliation is unproven, even when balances add up", () => {
  const result = reconcileStatement([], [{ asset: xlm, stroops: BigInt("1") }], [{ asset: xlm, stroops: BigInt("1") }], [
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
    ...entry("1", xlm, BigInt("1")), details: "=HYPERLINK(\"https://evil.example\")",
  }], [], [], []);
  assert.match(statementCsv(result), /'=HYPERLINK/);
});

import { parseStatementEffects, parseStatementFees, fetchAccountStatement } from "../src/lib/stellar/statement";
const source = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const stamp = "2026-12-18T10:00:00Z";
const op = (n: number) => (BigInt(1) << BigInt(32)) + BigInt(n);
const effect = (n: number, type: string, extra = {}, order = 1) => {
  const token = op(n).toString() + "-" + order;
  return { id: op(n).toString().padStart(19, "0") + "-" + String(order).padStart(10, "0"), paging_token: token, account: source, type, created_at: stamp, ...extra };
};
const xlmFields = { asset_type: "native" };
const usdcFields = { asset_type: "credit_alphanum4", asset_code: issued.code, asset_issuer: issued.type === "issued" ? issued.issuer : "" };
const poolId = "ab".repeat(32);
test("recorded-shaped effects account for create, merge, paths, trades, claimables and pools without duplicates", () => {
  const rows = [
    effect(1, "account_created", { starting_balance: "20" }),
    effect(2, "account_debited", { ...xlmFields, amount: "2" }),
    effect(3, "account_credited", { ...xlmFields, amount: "1" }),
    effect(4, "account_debited", { ...xlmFields, amount: "3" }),
    effect(4, "trade", { sold_asset_type: "native", sold_amount: "3", bought_asset_type: "credit_alphanum4", bought_asset_code: issued.code, bought_asset_issuer: usdcFields.asset_issuer, bought_amount: "6" }, 2),
    effect(5, "trade", { sold_asset_type: "native", sold_amount: "1", bought_asset_type: "credit_alphanum4", bought_asset_code: issued.code, bought_asset_issuer: usdcFields.asset_issuer, bought_amount: "2" }),
    effect(6, "claimable_balance_created"), effect(6, "account_debited", { ...xlmFields, amount: "1" }, 2),
    effect(7, "claimable_balance_claimed"), effect(7, "account_credited", { ...xlmFields, amount: "1" }, 2),
    effect(8, "liquidity_pool_deposited", { liquidity_pool: { id: poolId }, reserves_deposited: [{ asset: "native", amount: "2" }, { asset: issued.code + ":" + usdcFields.asset_issuer, amount: "1" }], shares_received: "3" }),
    effect(9, "liquidity_pool_withdrew", { liquidity_pool: { id: poolId }, reserves_received: [{ asset: "native", amount: "1" }, { asset: issued.code + ":" + usdcFields.asset_issuer, amount: "0.5" }], shares_redeemed: "1.5" }),
    effect(10, "liquidity_pool_trade", { sold: { asset: "native", amount: "1" }, bought: { asset: issued.code + ":" + usdcFields.asset_issuer, amount: "0.5" } }),
    effect(11, "account_credited", { ...xlmFields, amount: "5" }), effect(11, "account_removed", {}, 2),
  ];
  const result = parseStatementEffects(rows, source);
  assert.deepEqual(result.unknownEffects, []);
  const fees = parseStatementFees([{ hash: "a".repeat(64), fee_account: source, fee_charged: "100", successful: false, created_at: stamp }], source);
  const shares: StatementAsset = { type: "pool", code: "Pool shares", poolId };
  const report = reconcileStatement([...result.entries, ...fees.entries], [{ asset: xlm, stroops: BigInt(0) }, { asset: issued, stroops: BigInt(0) }, { asset: shares, stroops: BigInt(0) }], [{ asset: xlm, stroops: amountToStroops("19.99999") }, { asset: issued, stroops: amountToStroops("1") }, { asset: shares, stroops: amountToStroops("1.5") }], []);
  assert.equal(report.reconciled, true, JSON.stringify(report.positions.map(p => [p.asset.code, String(p.differenceStroops)])));
});
test("date range statement anchors to ledger, unknown effects stay visible and CSV is safe", async () => {
  const rows = [effect(1, "account_created", { starting_balance: "10", created_at: "2026-12-17T10:00:00Z" }), effect(2, "account_credited", { ...xlmFields, amount: "2" })];
  const fetchImpl = (async (url: string) => {
    const path = new URL(url).pathname;
    const headers = { "Latest-Ledger": "2" };
    const body = path === "/ledgers/2" ? { sequence: 2, closed_at: stamp } : path.endsWith("/effects") ? { _embedded: { records: rows } } :
      path.endsWith("/transactions") ? { _embedded: { records: [] } } : { account_id: source, balances: [{ ...xlmFields, balance: "12" }] };
    return new Response(JSON.stringify(body), { headers });
  }) as typeof fetch;
  const result = await fetchAccountStatement(source, "2026-12-18", "2026-12-18", { fetchImpl, now: () => new Date(stamp) });
  assert.ok(result.ok, result.ok ? "" : result.message);
  assert.equal(result.value.statement.reconciled, true);
  assert.equal(result.value.statement.positions[0].openingStroops, amountToStroops("10"));
  assert.equal(result.value.statement.positions[0].actualClosingStroops, amountToStroops("12"));
  const unknown = parseStatementEffects([effect(3, "future_effect")], source);
  assert.equal(unknown.unknownEffects[0].type, "future_effect");
});

test("history pagination does not skip or duplicate records and stops at snapshot", async () => {
  const records = [
    effect(1, "account_created", { starting_balance: "10" }),
    ...Array.from({ length: 201 }, (_, i) => effect(i + 2, "account_credited", { ...xlmFields, amount: "0.0000001" })),
  ];
  const cursors: string[] = [];
  let repeat = false;
  const fetchImpl = (async (url: string) => {
    const parsed = new URL(url), path = parsed.pathname;
    let body: unknown;
    if (path.endsWith("/effects")) {
      const cursor = parsed.searchParams.get("cursor");
      cursors.push(cursor ?? "");
      const start = cursor ? records.findIndex(r => r.paging_token === cursor) + (repeat ? 0 : 1) : 0;
      body = { _embedded: { records: records.slice(start, start + 200) } };
    } else if (path.endsWith("/transactions")) body = { _embedded: { records: [] } };
    else if (path === "/ledgers/2") body = { sequence: 2, closed_at: stamp };
    else body = { account_id: source, balances: [{ ...xlmFields, balance: "10.0000201" }] };
    return new Response(JSON.stringify(body), { headers: { "Latest-Ledger": "2" } });
  }) as typeof fetch;
  const options = { fetchImpl, now: () => new Date(stamp) };
  const result = await fetchAccountStatement(source, "2026-12-18", "2026-12-18", options);
  assert.ok(result.ok);
  assert.equal(result.value.statement.entries.length, 202);
  assert.equal(result.value.statement.reconciled, true);
  assert.equal(cursors[1], records[199].paging_token);
  repeat = true;
  assert.equal((await fetchAccountStatement(source, "2026-12-18", "2026-12-18", options)).ok, false);
});
test("independently observed absent merged account has zero balance only with complete removal history", async () => {
  const effects = [effect(1,"account_created",{starting_balance:"10"}),effect(2,"account_debited",{...xlmFields,amount:"10"}),effect(2,"account_removed",{},2)];
  const make = (complete:boolean) => (async (url:string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/effects")) return Response.json({_embedded:{records:complete?effects:effects.slice(0,2)}});
    if (path.endsWith("/transactions")) return Response.json({_embedded:{records:[]}});
    if (path==="/ledgers/2") return Response.json({sequence:2,closed_at:stamp});
    return Response.json({status:404,type:"https://stellar.org/horizon-errors/not_found"},{status:404,headers:{"Latest-Ledger":"2"}});
  }) as typeof fetch;
  const valid = await fetchAccountStatement(source,"2026-12-18","2026-12-18",{fetchImpl:make(true),now:()=>new Date(stamp)});
  assert.ok(valid.ok);assert.equal(valid.value.statement.reconciled,true);
  const incomplete = await fetchAccountStatement(source,"2026-12-18","2026-12-18",{fetchImpl:make(false),now:()=>new Date(stamp)});
  assert.ok(incomplete.ok);assert.equal(incomplete.value.statement.reconciled,false);
  assert.ok(incomplete.value.statement.unknownEffects.some(e=>e.type==="history_end"));
});
