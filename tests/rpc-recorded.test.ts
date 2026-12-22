import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Asset } from "@stellar/stellar-sdk";
import { readRpcAccount } from "../src/lib/stellar/rpc-accounts";
import { fetchTestnetAccountBalances } from "../src/lib/stellar/account-balances";
import { inspectTestnetRecipientReadiness } from "../src/lib/stellar/recipient-readiness";
import { buildUnsignedTestnetPaymentPreview } from "../src/lib/stellar/payment-preview";
import { createPaymentIntent } from "../src/lib/payments/intent";

function captured(name: string) { return JSON.parse(readFileSync(`tests/fixtures/rpc-read/${name}.json`, "utf8")); }
const source = captured("horizon-account");
const recipient = captured("horizon-recipient");
const sourceRpc = captured("rpc-account");
const recipientRpc = captured("rpc-recipient");
const feeRpc = captured("rpc-fees");
const asset = { type: "issued" as const, code: "FEYO", issuer: source.balances[0].asset_issuer as string };
const native = { type: "native" as const, code: "XLM" as const };
const draft = createPaymentIntent({ intentId: "pi_rpc_recorded", idempotencyKey: "rpc-recorded-preview-key", createdAt: "2026-12-19T10:05:00.000Z", destination: recipient.account_id, asset, amount: "0.1234567", network: "testnet" });
assert.ok(draft.ok);
const intent = draft.intent;
const json = (body: unknown, status = 200, ledger?: number) => new Response(JSON.stringify(body), { status, headers: ledger ? { "latest-ledger": String(ledger) } : {} });

for (const [horizon, rpc] of [[source, sourceRpc], [recipient, recipientRpc], [captured("horizon-offer-account"), captured("rpc-offer-account")]]) {
  test(`recorded field parity for ${horizon.account_id}`, async () => {
    const selectedAsset = new Asset(horizon.balances[0].asset_code, horizon.balances[0].asset_issuer);
    const result = await readRpcAccount(horizon.account_id, [selectedAsset], async () => json(rpc));
    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    for (const key of ["account_id", "sequence", "subentry_count", "num_sponsored", "num_sponsoring", "thresholds", "flags", "signers"] as const) assert.deepEqual(result.account[key], horizon[key], key);
    for (const line of result.account.balances) {
      const matching = horizon.balances.find((h: Record<string, unknown>) => h.asset_type === line.asset_type && (line.asset_type === "native" || h.asset_issuer === selectedAsset.getIssuer() && h.asset_code === selectedAsset.getCode()));
      assert.ok(matching);
      for (const [field, value] of Object.entries(line)) assert.deepEqual(value, field === "is_clawback_enabled" ? matching[field] ?? false : matching[field], field);
    }
    assert.equal(rpc.result.entries[0].lastModifiedLedgerSeq, horizon.last_modified_ledger);
    assert.equal(rpc.result.entries[1].lastModifiedLedgerSeq, horizon.balances[0].last_modified_ledger);
    assert.equal(result.completePortfolio, false);
  });
}

type Mode = "network" | "timeout" | "503" | "404" | "malformed" | "bad-xdr" | "rpc-missing" | "mixed";
function transport(mode: Mode) {
  let rpcCalls = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).includes("horizon-testnet")) {
      if (String(url).endsWith("/ledgers?order=desc&limit=1")) return json({ _embedded: { records: [{ sequence: 6330212, base_reserve_in_stroops: 5_000_000 }] } });
      if (mode === "network") throw new TypeError("Blocked Horizon");
      if (mode === "timeout") return new Promise<Response>(() => {});
      if (mode === "404") return json({}, 404, 6330210);
      if (mode === "malformed") return new Response("{", { status: 200 });
      if (mode === "mixed" && String(url).endsWith(source.account_id)) return json(source, 200, 6330193);
      return json({}, 503);
    }
    rpcCalls++;
    const request = JSON.parse(String(init?.body));
    if (request.method === "getFeeStats") return json(feeRpc);
    const selected = request.params.keys.includes(sourceRpc.result.entries[0].key) ? sourceRpc : recipientRpc;
    const entries = selected.result.entries.filter((entry: { key: string }) => request.params.keys.includes(entry.key));
    return json({ ...selected, result: { ...selected.result, entries: mode === "rpc-missing" ? [] : mode === "bad-xdr" ? [{ ...entries[0], xdr: "invalid" }] : entries } });
  };
  return { fetchImpl, count: () => rpcCalls };
}
for (const mode of ["network", "timeout", "503"] as const) test(`all three reads fall back on ${mode} with recorded responses`, async () => {
  const { fetchImpl } = transport(mode);
  const options = { fetchImpl, timeoutMs: 80 };
  const balance = await fetchTestnetAccountBalances(source.account_id, options);
  assert.ok(balance.ok);
  assert.equal(balance.value.balances.length, 1);
  assert.equal(balance.value.balances[0].balance, "23.9999700");
  assert.deepEqual(balance.value.observation, { provider: "Stellar RPC", ledger: 6330194 });
  const readiness = await inspectTestnetRecipientReadiness(recipient.account_id, asset, options);
  assert.equal(readiness.status, "trustline_present");
  assert.deepEqual(readiness.observation, { provider: "Stellar RPC", ledger: 6330211 });
  const preview = await buildUnsignedTestnetPaymentPreview(source.account_id, intent, options);
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.deepEqual(preview.preview.observations, { source: { provider: "Stellar RPC", ledger: 6330194 }, recipient: { provider: "Stellar RPC", ledger: 6330211 }, fee: { provider: "Stellar RPC", ledger: 6330212 } });
  assert.equal(preview.preview.signed, false);
  assert.equal(preview.preview.submitted, false);
});
for (const mode of ["404", "malformed", "bad-xdr", "rpc-missing"] as const) test(`all reads fail closed on ${mode}`, async () => {
  const transportState = transport(mode);
  const options = { fetchImpl: transportState.fetchImpl };
  const balance = await fetchTestnetAccountBalances(source.account_id, options);
  assert.equal(balance.ok, false);
  const readiness = await inspectTestnetRecipientReadiness(recipient.account_id, native, options);
  assert.notEqual(readiness.status, "funded_destination");
  const preview = await buildUnsignedTestnetPaymentPreview(source.account_id, intent, options);
  assert.equal(preview.ok, false);
  if (mode === "404" || mode === "rpc-missing") {
    assert.equal(!balance.ok && balance.error.code, "unfunded_account");
    assert.equal(readiness.status, "unfunded_destination");
  }
  if (mode === "404" || mode === "malformed") assert.equal(transportState.count(), 0);
});
test("mixed provider preview reports each actual observation independently", async () => {
  const result = await buildUnsignedTestnetPaymentPreview(source.account_id, intent, transport("mixed"));
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.preview.observations, { source: { provider: "Horizon", ledger: 6330193 }, recipient: { provider: "Stellar RPC", ledger: 6330211 }, fee: { provider: "Stellar RPC", ledger: 6330212 } });
});

test("Horizon missing account takes precedence when another preview read cannot reach either provider", async () => {
  const fetchImpl: typeof fetch = async url => {
    if (String(url).endsWith(source.account_id)) return json({}, 404, 6330193);
    throw new TypeError("unavailable");
  };
  const result = await buildUnsignedTestnetPaymentPreview(source.account_id, intent, { fetchImpl });
  assert.equal(!result.ok && result.error.code, "unfunded_source");
});
