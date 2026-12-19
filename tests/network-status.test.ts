import assert from "node:assert/strict";
import { test } from "node:test";
import { ledgerAgeMs, parseLatestLedger, parseTypicalFee, readHorizonStatus, readRpcStatus, singleFlight } from "../src/lib/stellar/network-status";

// Fixtures only: no live network.
const NOW = Date.parse("2026-12-19T12:00:00Z");
const ledgers = (closedAt: string, sequence: unknown = 1000) => ({ _embedded: { records: [{ sequence, closed_at: closedAt }] } });
const fees = { fee_charged: { p50: "100" } };
const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers });
const route = (handlers: Record<string, () => Response | Promise<Response>>): typeof fetch => async (input) => {
  const url = String(input);
  const key = Object.keys(handlers).find((k) => url.includes(k));
  if (!key) throw new Error("unexpected " + url);
  return handlers[key]();
};

test("a recent ledger is working and an old one is slow, with ledger, age and fee", async () => {
  const fresh = await readHorizonStatus({ now: () => NOW, fetchImpl: route({ "/ledgers": () => json(ledgers("2026-12-19T11:59:50Z")), "/fee_stats": () => json(fees) }) });
  assert.equal(fresh.state, "working");
  assert.equal(fresh.latestLedger, 1000);
  assert.equal(fresh.ledgerAgeSeconds, 10);
  assert.equal(fresh.typicalFeeStroops, "100");
  const old = await readHorizonStatus({ now: () => NOW, fetchImpl: route({ "/ledgers": () => json(ledgers("2026-12-19T11:50:00Z")), "/fee_stats": () => json(fees) }) });
  assert.equal(old.state, "slow");
  assert.match(old.label, /slow or behind/);
});

test("unavailable, malformed and failing fee data are told apart", async () => {
  const down = await readHorizonStatus({ now: () => NOW, fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(down.state, "unavailable");
  const bad = await readHorizonStatus({ now: () => NOW, fetchImpl: route({ "/ledgers": () => json({ nope: true }), "/fee_stats": () => json(fees) }) });
  assert.equal(bad.state, "unknown");
  const noFee = await readHorizonStatus({ now: () => NOW, fetchImpl: route({ "/ledgers": () => json(ledgers("2026-12-19T11:59:50Z")), "/fee_stats": () => new Response("x", { status: 500 }) }) });
  assert.equal(noFee.state, "working");
  assert.equal(noFee.typicalFeeStroops, undefined);
});

test("a wrong computer clock does not make a fresh ledger look old", async () => {
  const wrongLocal = NOW + 3 * 60 * 60 * 1000;
  const status = await readHorizonStatus({ now: () => wrongLocal, fetchImpl: route({ "/ledgers": () => json(ledgers("2026-12-19T11:59:50Z"), { date: new Date(NOW).toUTCString() }), "/fee_stats": () => json(fees) }) });
  assert.equal(status.state, "working");
  assert.equal(ledgerAgeMs(NOW, NOW - 10 * 60 * 1000), null);
});

test("RPC health: healthy, unhealthy, down and malformed", async () => {
  const rpc = (body: () => Response | Promise<Response>) => readRpcStatus({ fetchImpl: async () => body() });
  assert.equal((await rpc(() => json({ result: { status: "healthy", latestLedger: 55 } }))).state, "working");
  assert.equal((await rpc(() => json({ result: { status: "unhealthy" } }))).state, "unavailable");
  assert.equal((await rpc(() => new Response("x", { status: 503 }))).state, "unavailable");
  assert.equal((await rpc(() => json({ weird: 1 }))).state, "unknown");
});

test("one service working and one down are reported separately", async () => {
  const horizon = await readHorizonStatus({ now: () => NOW, fetchImpl: route({ "/ledgers": () => json(ledgers("2026-12-19T11:59:50Z")), "/fee_stats": () => json(fees) }) });
  const rpc = await readRpcStatus({ fetchImpl: async () => { throw new Error("offline"); } });
  assert.deepEqual([horizon.state, rpc.state], ["working", "unavailable"]);
});

test("parsers reject malformed data and a single flight shares one request", async () => {
  assert.equal(parseLatestLedger(ledgers("not a date")), null);
  assert.equal(parseLatestLedger(ledgers("2026-12-19T11:59:50Z", "7")), null);
  assert.equal(parseTypicalFee({ fee_charged: { p50: 100 } }), null);
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const read = singleFlight(async () => { calls += 1; await gate; return calls; });
  const first = read();
  const second = read();
  release();
  assert.deepEqual(await Promise.all([first, second]), [1, 1]);
  assert.equal(await read(), 2);
});
