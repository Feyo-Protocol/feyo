/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";
const http = require("node:http");
const source = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  if (path === "/health") return res.end("{}");
  if (path === "/ledgers") return res.end(JSON.stringify({ _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: 5000000 }] } }));
  if (path.startsWith("/accounts/")) return res.end(JSON.stringify({ account_id: destination, subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "10.0000000", selling_liabilities: "0.0000000" }] }));
  const hash = path.split("/")[2] || "";
  if (hash === "ef".repeat(32)) { res.writeHead(404); return res.end("{}"); }
  if (hash === "ff".repeat(32)) { res.writeHead(503); return res.end("{}"); }
  if (!["ab".repeat(32), "cd".repeat(32)].includes(hash)) { res.writeHead(404); return res.end("{}"); }
  if (path.endsWith("/operations")) return res.end(JSON.stringify({ _embedded: { records: [{
    id: "123456789", transaction_hash: hash, transaction_successful: true, source_account: source, type: "payment",
    from: source, to: destination, amount: hash === "cd".repeat(32) ? "1.0000000" : "12.5000000",
    asset_type: "native", extra: "::error::untrusted ledger text",
  }] } }));
  return res.end(JSON.stringify({ hash, ledger: 123456, successful: true, created_at: "2026-11-20T10:00:00Z",
    source_account: source, operation_count: 1, extra: "::error::untrusted ledger text" }));
}).listen(18765, "127.0.0.1");
