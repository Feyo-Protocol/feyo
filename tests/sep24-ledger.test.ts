import assert from "node:assert/strict";
import { test } from "node:test";
import { readDepositLedgerEvidence } from "../src/lib/anchors/sep24-deposit";

const HASH = "ab".repeat(32);
const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

test("anchor completion requires a successful matching Testnet ledger operation", async () => {
  const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ _embedded: { records: [{ transaction_successful: true, destination: ACCOUNT, asset_type: "credit_alphanum4", asset_code: "USD" }] } }), { status: 200 });
  const ok = await readDepositLedgerEvidence({ hash: HASH, account: ACCOUNT, assetCode: "USD", fetchImpl });
  assert.ok(ok.ok);
  const wrongAccount = await readDepositLedgerEvidence({ hash: HASH, account: ACCOUNT.slice(0, -1) + "B", assetCode: "USD", fetchImpl });
  assert.equal(wrongAccount.ok, false);
});

test("missing or malformed anchor hashes never become ledger evidence", async () => {
  assert.equal((await readDepositLedgerEvidence({ hash: "not-a-hash", account: ACCOUNT, assetCode: "USD", fetchImpl: fetch })).ok, false);
  const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ _embedded: { records: [{ transaction_successful: true, destination: ACCOUNT, asset_type: "credit_alphanum4", asset_code: "EUR" }] } }), { status: 200 });
  const result = await readDepositLedgerEvidence({ hash: HASH, account: ACCOUNT, assetCode: "USD", fetchImpl });
  assert.equal(result.ok, false);
});
