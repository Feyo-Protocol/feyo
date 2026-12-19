import assert from "node:assert/strict";
import { test } from "node:test";
import { CLASSIC_OPERATION_DESCRIPTIONS } from "../src/lib/stellar/transaction-inspector";
import { appendActivity, describeHorizonOperation, fetchActivityPage, filterActivity, horizonToInspectorInput, parseActivityPage, transactionOperationsUrl } from "../src/lib/stellar/activity";

// Synthetic Testnet public keys; fixtures only, no live network.
const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const OTHER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";

let next = 5000;
function op(type: string, extra: Record<string, unknown> = {}) {
  const id = String(next--);
  return { id, paging_token: id, type, transaction_hash: id.padStart(64, "b"), created_at: "2026-12-18T10:00:00Z", transaction_successful: true, source_account: ACCOUNT, ...extra };
}

const HORIZON_TYPES = [
  "create_account", "payment", "path_payment_strict_receive", "manage_sell_offer", "create_passive_sell_offer", "set_options", "change_trust",
  "allow_trust", "account_merge", "inflation", "manage_data", "bump_sequence", "manage_buy_offer", "path_payment_strict_send",
  "create_claimable_balance", "claim_claimable_balance", "begin_sponsoring_future_reserves", "end_sponsoring_future_reserves",
  "revoke_sponsorship", "clawback", "clawback_claimable_balance", "set_trust_line_flags", "liquidity_pool_deposit", "liquidity_pool_withdraw",
];

test("every classic operation type has a fixture and a readable row", () => {
  assert.equal(HORIZON_TYPES.length, Object.keys(CLASSIC_OPERATION_DESCRIPTIONS).length);
  for (const type of HORIZON_TYPES) {
    const row = describeHorizonOperation(op(type), ACCOUNT);
    assert.ok(row, type);
    assert.equal(row.explained, true, type);
    assert.ok(row.sentence.length > 10, type);
  }
});

test("Horizon fields are converted for the inspector", () => {
  const input = horizonToInspectorInput(op("payment", { to: OTHER, amount: "5.0000000", asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: OTHER, from: ACCOUNT }));
  assert.equal(input.type, "payment");
  assert.equal(input.destination, OTHER);
  assert.equal(input.asset, `USDC:${OTHER}`);
  assert.equal(input.amount, "5.0000000");
  const row = describeHorizonOperation(op("payment", { to: OTHER, amount: "5.0000000", asset_type: "native", from: ACCOUNT }), ACCOUNT)!;
  assert.ok(row.fields.some((f) => f.name === "amount" && f.value === "5.0000000"));
  assert.equal(row.category, "payments");
});

test("a failed transaction is shown as failed", () => {
  const row = describeHorizonOperation(op("payment", { transaction_successful: false, to: OTHER, amount: "1.0000000", asset_type: "native" }), ACCOUNT)!;
  assert.equal(row.failed, true);
  assert.match(row.sentence, /^Failed: /);
});

test("a new signer is highlighted with the inspector's risk level", () => {
  const row = describeHorizonOperation(op("set_options", { signer_key: OTHER, signer_weight: 1 }), ACCOUNT)!;
  assert.equal(row.category, "settings");
  assert.ok(row.risks.some((risk) => risk.level === "critical"));
});

test("an unknown operation is shown as not explained, never hidden", () => {
  const row = describeHorizonOperation(op("brand_new_operation"), ACCOUNT)!;
  assert.equal(row.explained, false);
  assert.match(row.sentence, /^Not explained:/);
  assert.equal(row.category, "other");
});

test("ledger text stays plain text and malformed records are counted", () => {
  const evil = "<img src=x onerror=alert(1)>";
  const row = describeHorizonOperation(op("manage_data", { name: evil, value: "AAAA" }), ACCOUNT)!;
  assert.ok(row.fields.some((f) => f.value.includes(evil)));
  assert.ok(!row.sentence.includes("<"));
  const parsed = parseActivityPage({ _embedded: { records: [op("payment", { to: OTHER, amount: "1.0000000", asset_type: "native" }), { id: "x" }, null] } }, ACCOUNT);
  assert.ok(parsed.ok);
  assert.equal(parsed.value.rows.length, 1);
  assert.equal(parsed.value.malformed, 2);
});

test("paging has no duplicates and filters select by category", () => {
  const a = op("payment", { to: OTHER, amount: "1.0000000", asset_type: "native" });
  const b = op("manage_sell_offer");
  const c = op("set_options", { home_domain: "example.com" });
  const first = parseActivityPage({ _embedded: { records: [a, b] } }, ACCOUNT);
  const second = parseActivityPage({ _embedded: { records: [b, c] } }, ACCOUNT);
  assert.ok(first.ok && second.ok);
  const merged = appendActivity(appendActivity(null, first.value), second.value);
  assert.deepEqual(merged.rows.map((r) => r.id), [a.id, b.id, c.id]);
  assert.equal(merged.nextCursor, c.id);
  assert.deepEqual(filterActivity(merged.rows, "trading").map((r) => r.id), [b.id]);
  assert.equal(filterActivity(merged.rows, "all").length, 3);
});

test("the request asks for failed transactions too and the hash search builds one safe URL", async () => {
  let requested = "";
  const result = await fetchActivityPage(ACCOUNT, { cursor: "123", fetchImpl: async (input) => { requested = String(input); return new Response(JSON.stringify({ _embedded: { records: [] } })); } });
  assert.ok(result.ok);
  assert.ok(requested.includes("include_failed=true") && requested.includes("cursor=123"));
  assert.equal((await fetchActivityPage(ACCOUNT, { fetchImpl: async () => new Response("", { status: 404 }) })).ok, false);
  assert.equal(transactionOperationsUrl("not a hash"), null);
  assert.ok(transactionOperationsUrl("ab".repeat(32))?.includes(`/transactions/${"ab".repeat(32)}/operations`));
});
