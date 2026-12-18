import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { join } from "node:path";
import { createServer } from "./server";

const source = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const asset = { type: "native", code: "XLM" };
const hash = "ab".repeat(32);
const payment = {
  source,
  destination,
  amount: "2",
  asset,
  transactionHash: hash,
};
const tools = [
  "check_testnet_recipient",
  "get_testnet_balances",
  "validate_payment_draft",
  "verify_testnet_payment",
];

test("stdio entry point exposes only four read-only tools", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(__dirname, "main.js")],
    }),
  );
  try {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name).sort(),
      tools,
    );
  } finally {
    await client.close();
  }
});

test("MCP client checks all outcomes, rejects unsafe inputs and bounds stalled reads", async () => {
  let mode = "verified";
  let reads = 0;
  const server = createServer(async (url, init) => {
    reads++;
    const path = new URL(String(url));
    assert.equal(path.origin, "https://horizon-testnet.stellar.org");
    assert.equal(init?.redirect, "error");
    if (mode === "timeout") return new Promise<Response>(() => {});
    if (mode === "not_found") return new Response(null, { status: 404 });
    if (mode === "unavailable") return new Response(null, { status: 503 });
    if (mode === "malformed") return Response.json({});
    if (path.pathname.includes("accounts"))
      return Response.json({
        account_id: destination,
        balances: [{ asset_type: "native", balance: "2.0000000" }],
      });
    if (path.pathname.endsWith("operations"))
      return Response.json({
        _embedded: {
          records: [
            {
              id: "123",
              type: "payment",
              source_account: source,
              from: source,
              to: destination,
              asset_type: "native",
              amount: mode === "mismatched" ? "1" : "2",
              transaction_hash: hash,
              transaction_successful: true,
            },
          ],
        },
      });
    return Response.json({
      hash,
      source_account: source,
      ledger: 123,
      created_at: "2026-12-10T12:00:00Z",
      operation_count: 1,
      successful: mode !== "failed",
    });
  }, 150);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const secret = "S" + "A".repeat(55);
  async function call(
    name: string,
    args: Record<string, unknown>,
    status: string,
  ) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.ok(result.structuredContent && typeof result.structuredContent === "object" && "status" in result.structuredContent);
    assert.equal(result.structuredContent.status, status);
  }
  try {
    await call(tools[2], { destination, asset, amount: "2" }, "valid_draft");
    for (const fields of [
      { amount: 2 },
      { amount: "0" },
      { issuer: secret },
      { destination: secret },
      { asset: { ...asset, extra: secret } },
      { url: "https://example.com" },
    ])
      await call(tools[3], { ...payment, ...fields }, "invalid_request");
    assert.equal(reads, 0);
    await call(tools[0], { destination, asset }, "funded_destination");
    await call(tools[1], { address: destination }, "balances");
    for (mode of [
      "verified",
      "not_found",
      "failed",
      "mismatched",
      "malformed",
      "unavailable",
      "timeout",
    ])
      await call(tools[3], payment, mode === "timeout" ? "unavailable" : mode);
  } finally {
    await client.close();
    await server.close();
  }
});
