import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { xdr } from "@stellar/stellar-sdk";
import { revokedPoolShares } from "../src/lib/stellar/statement-revocations";
import type { StatementEntry } from "../src/lib/stellar/statement";
import { parseStatementEffects, parseStatementFees, reconcileStatement, amountToStroops, type StatementAsset } from "../src/lib/stellar/statement";

const dir = join(process.cwd(), "tests/fixtures/statement-recorded");
type BalanceRow = { asset_type: string; asset_code?: string; asset_issuer?: string; liquidity_pool_id?: string; balance: string };
type Fixture = { provenance: { provider: string; snapshotLedger: string; snapshotAt: string }; account: string; absentAccount?: boolean; balances: BalanceRow[]; effects: Array<{ type: string; paging_token: string; created_at: string }>; transactions: unknown[]; operations: Array<{ id: string; type: string; transaction_hash: string }> };
function asset(row: BalanceRow): StatementAsset {
  if (row.asset_type === "native") return { type: "native", code: "XLM" };
  if (row.asset_type === "liquidity_pool_shares") return { type: "pool", code: "Pool shares", poolId: row.liquidity_pool_id! };
  return { type: "issued", code: row.asset_code!, issuer: row.asset_issuer! };
}
const fixtures: Fixture[] = readdirSync(dir).filter(f => /^[A-Z0-9]{8}\.json$/.test(f)).map(f => JSON.parse(readFileSync(join(dir,f),"utf8")));
type Revocation = { operation: { id: string; type: string; source_account: string; trustor: string; transaction_hash: string; transaction_successful: boolean; created_at: string }; rpc: { status: string; txHash: string; ledger: number; resultMetaXdr: string } };
const revocations: Revocation[] = JSON.parse(readFileSync(join(dir,"revocations-meta.json"),"utf8"));
function recordedRevocationEntries(fixture: Fixture) {
  const entries: StatementEntry[] = [];
  const understood = new Set<string>();
  for (const { operation, rpc } of revocations) {
    if (operation.trustor !== fixture.account && operation.source_account !== fixture.account) continue;
    assert.equal(rpc.status,"SUCCESS");
    assert.equal(rpc.txHash,operation.transaction_hash);
    assert.equal(rpc.ledger,Number(BigInt(operation.id)>>BigInt(32)));
    assert.equal(operation.transaction_successful,true);
    assert.equal(operation.type,"set_trust_line_flags");
    assert.ok(fixture.operations.some(o=>o.id===operation.id && o.transaction_hash===rpc.txHash));
    const meta = xdr.TransactionMeta.fromXDR(rpc.resultMetaXdr,"base64");
    const ops = meta.type === "operations" ? meta.value : meta.value.operations;
    const index = Number(BigInt(operation.id)&BigInt(4095))-1;
    assert.ok(ops[index]);
    const pools = revokedPoolShares(ops[index].changes,operation.trustor);
    assert.ok(pools.size>0);
    if (fixture.account===operation.trustor) for (const [poolId,shares] of pools) {
      entries.push({asset:{type:"pool",code:"Pool shares",poolId},deltaStroops:-shares,id:operation.id+":revoked:"+poolId,operation:"liquidity_pool_revoked",createdAt:operation.created_at,details:"Recorded Testnet removed trustline"});
    }
    understood.add(operation.id);
  }
  return {entries,understood};
}
for (const fixture of fixtures) {
  test("recorded Testnet history reconciles against observed balance: " + fixture.account.slice(0,8), () => {
    assert.equal(fixture.provenance.provider,"https://horizon-testnet.stellar.org");
    assert.equal(fixture.effects[0].type,"account_created");
    if (fixture.absentAccount) { assert.equal(fixture.balances.length,0); assert.equal(fixture.effects.at(-1)?.type,"account_removed"); }
    const cap = (BigInt(fixture.provenance.snapshotLedger)+BigInt(1)) << BigInt(32);
    const operationIds = new Set(fixture.operations.map(o=>o.id));
    for (const effect of fixture.effects) {
      assert.ok(BigInt(effect.paging_token.split("-")[0]) < cap);
      assert.ok(Date.parse(effect.created_at) <= Date.parse(fixture.provenance.snapshotAt));
      assert.ok(operationIds.has(effect.paging_token.split("-")[0]));
    }
    const revoked = recordedRevocationEntries(fixture);
    const parsed = parseStatementEffects(fixture.effects,fixture.account,revoked.understood);
    const fees = parseStatementFees(fixture.transactions,fixture.account);
    const entries = [...parsed.entries,...fees.entries,...revoked.entries];
    const closing = fixture.balances.map(b=>({asset:asset(b),stroops:amountToStroops(b.balance)}));
    // Complete history from account creation: before the first ledger the account
    // did not exist, so each asset starts at zero. Closing is a captured independent
    // Horizon account read, never derived by summing the effects here.
    // Absent assets in the complete account-balance response have no remaining
    // trustline balance. This includes a genuinely removed pool-share trustline.
    for (const e of entries) if (!closing.some(b=>JSON.stringify(b.asset)===JSON.stringify(e.asset))) closing.push({asset:e.asset,stroops:BigInt(0)});
    const opening = closing.map(b=>({...b,stroops:BigInt(0)}));
    const result = reconcileStatement(entries,opening,closing,[...parsed.unknownEffects,...fees.unknownEffects]);
    assert.equal(result.reconciled,true,JSON.stringify(result.positions.map(p=>[p.asset.code,p.differenceStroops.toString()])));
    assert.ok(result.positions.every(p=>p.differenceStroops===BigInt(0)));
  });
}
test("recorded operations distinguish real payments, merge, path, claims and pool activity", () => {
  const covered = new Set(fixtures.flatMap(f=>f.operations.map(o=>o.type)));
  for (const type of ["create_account","payment","account_merge","path_payment_strict_send","create_claimable_balance","claim_claimable_balance","liquidity_pool_deposit","liquidity_pool_withdraw","set_trust_line_flags"]) assert.ok(covered.has(type),type);
  const types = new Set(fixtures.flatMap(f=>f.effects.map(e=>e.type)));
  assert.ok(types.has("trade"));assert.ok(types.has("liquidity_pool_trade"));
  assert.ok(types.has("account_removed"));assert.ok(types.has("liquidity_pool_revoked"));assert.ok(types.has("liquidity_pool_withdrew"));
});

test("recorded issuer revocation affects trustor, not issuer, and reconciles nonzero opening at operation ledger boundary", () => {
  const fixture = fixtures.find(f=>f.account.startsWith("GDRBM6CE"))!;
  const issuer = fixtures.find(f=>f.account.startsWith("GB5O4GOL"))!;
  const a=recordedRevocationEntries(fixture), b=recordedRevocationEntries(issuer);
  assert.equal(a.entries.length,1);
  assert.equal(a.entries[0].deltaStroops,-BigInt("1001234567"));
  assert.equal(b.entries.length,0);
  const e = parseStatementEffects(fixture.effects,fixture.account,a.understood);
  const f = parseStatementFees(fixture.transactions,fixture.account);
  const entries = [...e.entries,...f.entries,...a.entries];
  const start=Date.parse("2026-12-16T00:00:00Z");
  // Choosing the exact revocation day and reading the closing snapshot
  // after it: use a ledger immediately before the operation for the opening
  // if all earlier history is on the same UTC date.
  const boundary=Date.parse(a.entries[0].createdAt);
  assert.ok(boundary>=start);
  const closing=fixture.balances.map(r=>({asset:asset(r),stroops:amountToStroops(r.balance)}));
  for (const entry of entries) if (!closing.some(b=>JSON.stringify(b.asset)===JSON.stringify(entry.asset))) closing.push({asset:entry.asset,stroops:BigInt(0)});
  const opening = closing.map(b=>({asset:b.asset,stroops:entries.filter(e=>Date.parse(e.createdAt)<boundary&&JSON.stringify(e.asset)===JSON.stringify(b.asset)).reduce((n,e)=>n+e.deltaStroops,BigInt(0))}));
  const result=reconcileStatement(entries.filter(e=>Date.parse(e.createdAt)>=boundary),opening,closing,[...e.unknownEffects,...f.unknownEffects]);
  assert.equal(result.reconciled,true);
  assert.ok(result.positions.some(p=>p.openingStroops>BigInt(0)));
});
test("recorded pool withdrawal date range reconciles against independently read later snapshot", () => {
  const fixture = fixtures.find(f=>f.account.startsWith("GBICDCAN"))!;
  const e=parseStatementEffects(fixture.effects,fixture.account), f=parseStatementFees(fixture.transactions,fixture.account);
  const entries=[...e.entries,...f.entries];
  const withdrawal=entries.find(x=>x.operation==="liquidity_pool_withdrew")!;
  const boundary=Date.parse(withdrawal.createdAt.slice(0,10)+"T00:00:00Z");
  const closing=fixture.balances.map(r=>({asset:asset(r),stroops:amountToStroops(r.balance)}));
  for (const entry of entries) if (!closing.some(b=>JSON.stringify(b.asset)===JSON.stringify(entry.asset))) closing.push({asset:entry.asset,stroops:BigInt(0)});
  const opening=closing.map(b=>({asset:b.asset,stroops:entries.filter(x=>Date.parse(x.createdAt)<boundary&&JSON.stringify(x.asset)===JSON.stringify(b.asset)).reduce((sum,x)=>sum+x.deltaStroops,BigInt(0))}));
  const result=reconcileStatement(entries.filter(x=>Date.parse(x.createdAt)>=boundary),opening,closing,[...e.unknownEffects,...f.unknownEffects]);
  assert.equal(result.reconciled,true);
  assert.ok(result.entries.some(x=>x.operation==="liquidity_pool_withdrew"));
  assert.ok(result.positions.every(p=>p.openingStroops===BigInt(0)));
});
