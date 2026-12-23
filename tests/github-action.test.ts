import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { check } from "../packages/github-action/runner";

const source = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const hash = "ab".repeat(32);
const input = { mode: "payment", hash, source, destination, amount: "12.5", asset: "native", assetCode: "", issuer: "", wait: "0", failUnavailable: "true" };

test("both modes use a local fake Horizon and never treat uncertainty as verified", async () => {
  let mode = "verified";
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (mode === "unavailable") { res.writeHead(503); return res.end("{}"); }
    if (mode === "not_found") { res.writeHead(404); return res.end("{}"); }
    if (req.url?.startsWith("/ledgers")) return res.end(JSON.stringify({ _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: 5000000 }] } }));
    if (req.url?.startsWith("/accounts/")) return res.end(JSON.stringify({ account_id: destination, subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "10.0000000", selling_liabilities: "0.0000000" }] }));
    if (req.url?.includes("/operations")) return res.end(JSON.stringify({ _embedded: { records: [{
      id: "123456789", transaction_hash: hash, transaction_successful: true, source_account: source, type: "payment",
      from: source, to: destination, amount: mode === "mismatched" ? "1.0000000" : "12.5000000", asset_type: "native",
    }] } }));
    return res.end(JSON.stringify({ hash, ledger: 123456, successful: true, created_at: "2026-11-20T10:00:00Z", source_account: source, operation_count: 1 }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw Error("No local server");
  const fakeFetch: typeof fetch = async (request, options) => {
    const original = new URL(String(request));
    assert.equal(original.origin, "https://horizon-testnet.stellar.org");
    return fetch("http://127.0.0.1:" + address.port + original.pathname + original.search, options);
  };
  try {
    assert.equal(await check(input, fakeFetch), "verified");
    assert.equal(await check({ ...input, mode: "balance", amount: "1" }, fakeFetch), "verified");
    assert.equal(await check({ ...input, mode: "balance", amount: "11" }, fakeFetch), "mismatched");
    mode = "mismatched"; assert.equal(await check(input, fakeFetch), "mismatched");
    mode = "not_found"; assert.equal(await check(input, fakeFetch), "not_found");
    mode = "unavailable"; assert.equal(await check(input, fakeFetch), "unavailable");
  } finally { server.close(); await once(server, "close"); }
});
