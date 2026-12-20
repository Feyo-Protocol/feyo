import assert from "node:assert/strict";
import { test } from "node:test";
import { createFriendbotFunder, fundAndReadBalance, requestFriendbotFunding, type FriendbotResult } from "../src/lib/stellar/friendbot";

// Synthetic Testnet public key; fixtures only, no live network.
const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const answering = (status: number, body = "{}"): typeof fetch => async () => new Response(body, { status });

test("each Friendbot answer maps to its own typed result", async () => {
  assert.deepEqual(await requestFriendbotFunding(ACCOUNT, { fetchImpl: answering(200) }), { status: "funded" });
  assert.deepEqual(
    await requestFriendbotFunding(ACCOUNT, { fetchImpl: answering(400, '{"detail":"op_already_exists"}') }),
    { status: "already_funded" },
  );
  const limited = await requestFriendbotFunding(ACCOUNT, { fetchImpl: answering(429) });
  assert.equal(limited.status, "rate_limited");
  const failed = await requestFriendbotFunding(ACCOUNT, { fetchImpl: answering(500) });
  assert.equal(failed.status, "unavailable");
  const other = await requestFriendbotFunding(ACCOUNT, { fetchImpl: answering(400, '{"detail":"bad"}') });
  assert.equal(other.status, "unavailable");
  const offline = await requestFriendbotFunding(ACCOUNT, { fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(offline.status, "unavailable");
});

test("an invalid address sends no request", async () => {
  let calls = 0;
  const result = await requestFriendbotFunding("not-an-address", { fetchImpl: async () => { calls += 1; return new Response("{}"); } });
  assert.equal(result.status, "unavailable");
  assert.equal(calls, 0);
});

test("the request asks Friendbot for exactly this address", async () => {
  let requested = "";
  await requestFriendbotFunding(ACCOUNT, { fetchImpl: async (input) => { requested = String(input); return new Response("{}"); } });
  assert.equal(requested, `https://friendbot.stellar.org/?addr=${ACCOUNT}`);
});

test("a double click sends one request and a later click can send another", async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const fund = createFriendbotFunder({ fetchImpl: async () => { calls += 1; await gate; return new Response("{}"); } });
  const first = fund(ACCOUNT);
  const second = fund(ACCOUNT);
  release();
  assert.deepEqual(await Promise.all([first, second]), [{ status: "funded" }, { status: "funded" }]);
  assert.equal(calls, 1);
  await fund(ACCOUNT);
  assert.equal(calls, 2);
});

test("the balance is read again after funding and never after a failure", async () => {
  const balances = { address: ACCOUNT, network: "testnet" as const, omittedPoolShares: 0, balances: [{ kind: "native" as const, assetType: "native" as const, code: "XLM" as const, balance: "10000.0000000" }] };
  let reads = 0;
  const readBalances = async () => { reads += 1; return { ok: true as const, value: balances }; };

  const funded = await fundAndReadBalance(ACCOUNT, { fund: async () => ({ status: "funded" }), readBalances });
  assert.equal(funded.balances, balances);
  assert.equal(reads, 1);

  const limited: FriendbotResult = { status: "rate_limited", message: "wait" };
  const refused = await fundAndReadBalance(ACCOUNT, { fund: async () => limited, readBalances });
  assert.equal(refused.balances, null);
  assert.equal(reads, 1);

  const unread = await fundAndReadBalance(ACCOUNT, {
    fund: async () => ({ status: "already_funded" }),
    readBalances: async () => ({ ok: false as const, error: { code: "network_error" as const, message: "down" } }),
  });
  assert.equal(unread.result.status, "already_funded");
  assert.equal(unread.balances, null);
});


test("funding refuses another origin and bounds a stalled response body", async () => {
  let calls = 0;
  const refused = await requestFriendbotFunding(ACCOUNT, { friendbotUrl: "https://example.invalid/", fetchImpl: async () => { calls++; return new Response("{}"); } });
  assert.equal(refused.status, "unavailable"); assert.equal(calls, 0);
  const stalled = await requestFriendbotFunding(ACCOUNT, { timeoutMs: 10, fetchImpl: async () => ({ ok: false, status: 400, text: () => new Promise<string>(() => {}) }) as Response });
  assert.equal(stalled.status, "unavailable");
});
