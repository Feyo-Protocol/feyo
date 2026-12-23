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

interface BatchBody {
  status?: string; error?: string;
  results: { index: number; status: string; duplicateOf?: number }[];
  summary: Record<string, number>;
}
const batch = async (url: string, body: unknown) => {
  const response = await fetch(`${url}/v1/verify/batch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as BatchBody };
};
const verifiedResult = (hash: string): TestnetPaymentVerificationResult => ({
  status: "verified", network: "testnet",
  evidence: { transactionHash: hash, ledger: 1, ledgerClosedAt: "2026-11-20T10:00:00Z", operationId: "1", amountStroops: "125000000", asset: { type: "native", code: "XLM" } },
} as unknown as TestnetPaymentVerificationResult);

test("batch: mixed results keep input order and one bad item does not fail the others", async () => {
  const hashB = "cd".repeat(32), hashC = "ef".repeat(32);
  await withServer({
    verify: async (expected) => {
      if (expected.transactionHash === HASH) return verifiedResult(HASH);
      if (expected.transactionHash === hashB) return { status: "not_found", network: "testnet", transactionHash: hashB, message: "m" };
      return { status: "unavailable", network: "testnet", stage: "transaction", message: "m" };
    },
  }, async (url) => {
    const res = await batch(url, { payments: [
      { ...valid, transactionHash: hashC },
      { ...valid, amount: 12.5 },
      valid,
      { ...valid, transactionHash: hashB },
      "not an object",
    ] });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "batch_complete");
    assert.deepEqual(res.body.results.map((r) => r.index), [0, 1, 2, 3, 4]);
    assert.deepEqual(res.body.results.map((r) => r.status),
      ["unavailable", "invalid_request", "verified", "not_found", "invalid_request"]);
    assert.equal(res.body.summary.total, 5);
    assert.equal(res.body.summary.verified, 1);
  });
});

test("batch: the same transaction twice is marked duplicate and checked once", async () => {
  let calls = 0;
  await withServer({ verify: async () => { calls += 1; return verifiedResult(HASH); } }, async (url) => {
    const res = await batch(url, { payments: [valid, { ...valid, amount: "1" }, { ...valid, transactionHash: HASH.toUpperCase() }] });
    assert.deepEqual(res.body.results.map((r) => r.status), ["verified", "duplicate", "duplicate"]);
    assert.equal(res.body.results[1].duplicateOf, 0);
    assert.equal(calls, 1);
  });
});

test("batch: a total time limit marks unfinished items could_not_check", async () => {
  await withServer({
    batchConcurrency: 1, batchTimeoutMs: 60,
    verify: async (expected) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return verifiedResult(expected.transactionHash);
    },
  }, async (url) => {
    const res = await batch(url, { payments: [valid, { ...valid, transactionHash: "cd".repeat(32) }] });
    assert.deepEqual(res.body.results.map((r) => r.status), ["could_not_check", "could_not_check"]);
  });
});

test("batch: concurrency is bounded and order is preserved", async () => {
  let active = 0, peak = 0;
  await withServer({
    batchConcurrency: 2, ratePerMinute: 100,
    verify: async (expected) => {
      active += 1; peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 30));
      active -= 1;
      return verifiedResult(expected.transactionHash);
    },
  }, async (url) => {
    const payments = Array.from({ length: 6 }, (_, i) => ({ ...valid, transactionHash: String(i).repeat(64).slice(0, 64) }));
    const res = await batch(url, { payments });
    assert.ok(peak <= 2, `peak ${peak}`);
    assert.deepEqual(res.body.results.map((r) => r.index), [0, 1, 2, 3, 4, 5]);
  });
});

test("batch: size and count limits are enforced", async () => {
  await withServer({ verify: async () => { throw new Error("must not be called"); } }, async (url) => {
    assert.equal((await batch(url, { payments: Array.from({ length: 51 }, () => valid) })).body.error, "too_many_payments");
    assert.equal((await batch(url, { payments: [] })).status, 400);
    assert.equal((await batch(url, { payments: "nope" })).status, 400);
    assert.equal((await batch(url, { payments: [valid], extra: 1 })).body.error, "unknown_field");
    assert.equal((await batch(url, "x".repeat(100_000))).status, 413);
    assert.equal((await fetch(`${url}/v1/verify/batch`)).status, 405);
  });
});

test("metrics are off by default, and when on they carry no addresses or hashes", async () => {
  await withServer({ verify: async () => verifiedResult(HASH) }, async (url) => {
    assert.equal((await fetch(`${url}/metrics`)).status, 404);
  });
  await withServer({
    metricsEnabled: true,
    verify: async (expected) => expected.transactionHash === HASH
      ? verifiedResult(HASH)
      : { status: "unavailable", network: "testnet", stage: "transaction", message: "m" },
  }, async (url) => {
    await post(url, valid);
    await batch(url, { payments: [{ ...valid, transactionHash: "cd".repeat(32) }, valid] });
    const response = await fetch(`${url}/metrics`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/plain/);
    const text = await response.text();
    assert.match(text, /feyo_verify_requests_total\{route="verify",status="200"\} 1/);
    assert.match(text, /feyo_verify_results_total\{status="verified"\} 2/);
    assert.match(text, /feyo_verify_results_total\{status="unavailable"\} 1/);
    assert.match(text, /feyo_verify_horizon_errors_total\{kind="unavailable"\} 1/);
    assert.match(text, /feyo_verify_request_duration_seconds_bucket\{route="verify_batch",le="\+Inf"\} 1/);
    assert.ok(!text.includes(HASH) && !text.includes(SOURCE) && !text.includes(DESTINATION));
  });
});

test("openapi describes batch and metrics, matching real response statuses", async () => {
  assert.ok(openapi.paths["/v1/verify/batch"].post);
  assert.ok(openapi.paths["/metrics"].get);
  const batchResponses = Object.keys(openapi.paths["/v1/verify/batch"].post.responses);
  await withServer({ metricsEnabled: true, verify: async () => verifiedResult(HASH) }, async (url) => {
    const ok = await batch(url, { payments: [valid] });
    assert.ok(batchResponses.includes(String(ok.status)));
    assert.equal(ok.body.results[0].status, "verified");
    const bad = await batch(url, { payments: [] });
    assert.ok(batchResponses.includes(String(bad.status)));
    const metrics = await fetch(`${url}/metrics`);
    assert.ok(Object.keys(openapi.paths["/metrics"].get.responses).includes(String(metrics.status)));
  });
});
