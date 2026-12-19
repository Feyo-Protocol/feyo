import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { createVerifyServer, mapResult } from "../packages/verify-server/server";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import { verifyTestnetPayment, type TestnetHorizonVerificationClient, type TestnetPaymentVerificationResult } from "../src/lib/stellar/payment-verification";

// Fixtures only: a fake Horizon behind the verifier and a real local server on a free port.
const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const HASH = "ab".repeat(32);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const horizon: TestnetHorizonVerificationClient = {
  horizonUrl: STELLAR_TESTNET_HORIZON_URL,
  networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  getTransaction: async () => json({ hash: HASH, ledger: 123456, successful: true, created_at: "2026-11-20T10:00:00Z", source_account: SOURCE, operation_count: 1 }),
  getOperations: async () => json({ _embedded: { records: [{ id: "123456789", transaction_hash: HASH, transaction_successful: true, source_account: SOURCE, type: "payment", from: SOURCE, to: DESTINATION, amount: "12.5000000", asset_type: "native" }] } }),
};
const valid = { transactionHash: HASH, source: SOURCE, destination: DESTINATION, amount: "12.5", asset: { type: "native" } };
const openapi = JSON.parse(readFileSync(join(process.cwd(), "packages/verify-server/openapi.json"), "utf8"));
const documented = Object.keys(openapi.paths["/v1/verify"].post.responses);
const observed = new Set<string>();

async function withServer(options: Parameters<typeof createVerifyServer>[0], run: (url: string) => Promise<void>) {
  const server = createVerifyServer(options);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
const post = async (url: string, body: unknown, headers: Record<string, string> = { "Content-Type": "application/json" }) => {
  const response = await fetch(`${url}/v1/verify`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  observed.add(String(response.status));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

test("the real verifier through the real server: exact payment is verified, a different amount is not", async () => {
  await withServer({ verify: (expected) => verifyTestnetPayment(expected, { client: horizon, now: () => new Date("2026-11-20T10:01:00.000Z") }) }, async (url) => {
    const ok = await post(url, valid);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.status, "verified");
    const wrong = await post(url, { ...valid, amount: "13" });
    assert.equal(wrong.status, 409);
    assert.equal(wrong.body.status, "mismatched");
  });
});

test("every verifier result has one documented response and only verified is a 2xx", () => {
  const results: TestnetPaymentVerificationResult[] = [
    { status: "not_found", network: "testnet", transactionHash: HASH, message: "m" },
    { status: "failed", network: "testnet", transactionHash: HASH, ledger: 1, message: "m" },
    { status: "mismatched", network: "testnet", transactionHash: HASH, ledger: 1, mismatches: ["amount"], paymentOperationCount: 1, message: "m" },
    { status: "invalid_request", network: "testnet", issues: ["x"], message: "m" },
    { status: "unavailable", network: "testnet", stage: "transaction", message: "m" },
    { status: "malformed", network: "testnet", transactionHash: HASH, stage: "operations", details: "d", message: "m" },
  ];
  const mapped = results.map((result) => mapResult(result));
  assert.deepEqual(mapped.map((m) => m.status), [404, 409, 409, 400, 503, 502]);
  assert.deepEqual(mapped.map((m) => m.body.status), results.map((r) => r.status));
  for (const { status } of mapped) assert.ok(documented.includes(String(status)), String(status));
});

test("oversized, malformed, numeric-amount, unknown-field and wrong-type requests are refused", async () => {
  await withServer({ verify: async () => { throw new Error("must not be called"); } }, async (url) => {
    assert.equal((await post(url, "x".repeat(10_000))).status, 413);
    assert.equal((await post(url, "{not json")).status, 400);
    assert.equal((await post(url, { ...valid, amount: 12.5 })).status, 400);
    assert.equal((await post(url, { ...valid, extra: 1 })).body.error, "unknown_field");
    assert.equal((await post(url, { ...valid, asset: { type: "native", code: "X" } })).status, 400);
    assert.equal((await post(url, { ...valid, transactionHash: "zz" })).body.status, "invalid_request");
    assert.equal((await post(url, valid, { "Content-Type": "text/plain" })).status, 415);
  });
});

test("clients are rate limited, health answers and unknown paths are 404", async () => {
  let clock = 0;
  await withServer({ ratePerMinute: 2, now: () => clock, verify: async () => ({ status: "not_found", network: "testnet", transactionHash: HASH, message: "m" }) }, async (url) => {
    assert.equal((await post(url, valid)).status, 404);
    assert.equal((await post(url, valid)).status, 404);
    assert.equal((await post(url, valid)).status, 429);
    clock = 61_000;
    assert.equal((await post(url, valid)).status, 404);
    const health = await fetch(`${url}/v1/health`);
    assert.deepEqual(await health.json(), { status: "ok", network: "testnet" });
    assert.equal((await fetch(`${url}/nope`)).status, 404);
  });
  for (const status of observed) assert.ok(documented.includes(status), `undocumented status ${status}`);
});
