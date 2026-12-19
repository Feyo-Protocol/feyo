import assert from "node:assert/strict";
import { test } from "node:test";
import { describeDepositStatus, isTestAnchorUrl, MAX_POLL_ATTEMPTS, openAnchorWindow, pollDelayMs, readDepositStatus, startInteractiveDeposit } from "../src/lib/anchors/sep24-deposit";

// Mocked test anchor; the token below is a fixture, not a real credential.
const SERVER = "https://testanchor.stellar.org/sep24";
const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const TOKEN = "fixture-token";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const start = (fetchImpl: typeof fetch, overrides: Partial<Parameters<typeof startInteractiveDeposit>[0]> = {}) =>
  startInteractiveDeposit({ transferServer: SERVER, token: TOKEN, account: ACCOUNT, assetCode: "SRT", fetchImpl, ...overrides });

test("a deposit can be started and the token only travels in the header", async () => {
  let seen: { url: string; init?: RequestInit } | undefined;
  const result = await start(async (input, init) => {
    seen = { url: String(input), init };
    return json({ type: "interactive_customer_info_needed", id: "abc-123", url: "https://testanchor.stellar.org/sep24/interactive?id=abc-123" });
  });
  assert.deepEqual(result, { ok: true, id: "abc-123", url: "https://testanchor.stellar.org/sep24/interactive?id=abc-123" });
  assert.equal(seen?.url, "https://testanchor.stellar.org/sep24/transactions/deposit/interactive");
  assert.equal((seen?.init?.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`);
  assert.ok(!String(seen?.init?.body).includes(TOKEN));
  assert.ok(!seen?.url.includes(TOKEN));
});

test("a wrong address, expired sign-in, outage and bad answers each have a clear message", async () => {
  const wrongServer = await start(async () => json({}), { transferServer: "https://evil.example/sep24" });
  assert.ok(!wrongServer.ok && wrongServer.code === "wrong_address");
  const redirect = await start(async () => json({ id: "x1", url: "https://evil.example/pay" }));
  assert.ok(!redirect.ok && redirect.code === "wrong_address");
  const expired = await start(async () => json({}, 403));
  assert.ok(!expired.ok && expired.code === "expired_sign_in");
  const down = await start(async () => { throw new Error("offline"); });
  assert.ok(!down.ok && down.code === "unavailable");
  const odd = await start(async () => json({ id: "bad id!", url: "https://testanchor.stellar.org/x" }));
  assert.ok(!odd.ok && odd.code === "malformed");
  const broken = await start(async () => new Response("not json"));
  assert.ok(!broken.ok && broken.code === "malformed");
});

test("only test anchor addresses are opened, and a blocked window is reported", () => {
  assert.equal(isTestAnchorUrl("https://testanchor.stellar.org/a"), true);
  for (const bad of ["http://testanchor.stellar.org/a", "https://testanchor.stellar.org.evil.example/a", "https://user:pw@testanchor.stellar.org/a", "javascript:alert(1)", 5]) assert.equal(isTestAnchorUrl(bad), false);
  assert.equal(openAnchorWindow("https://testanchor.stellar.org/a", () => ({})), "opened");
  assert.equal(openAnchorWindow("https://testanchor.stellar.org/a", () => null), "blocked");
  let called = false;
  assert.equal(openAnchorWindow("https://evil.example/a", () => { called = true; return {}; }), "refused");
  assert.equal(called, false);
});

test("every status has plain words and an unknown one assumes nothing", () => {
  for (const status of ["incomplete", "pending_user_transfer_start", "pending_anchor", "pending_stellar", "pending_external", "pending_trust", "pending_user", "completed", "refunded", "expired", "no_market", "too_small", "too_large", "error"]) {
    assert.equal(describeDepositStatus(status).known, true, status);
  }
  assert.match(describeDepositStatus("completed").message, /Check your balance on the ledger/);
  const unknown = describeDepositStatus("something_new");
  assert.equal(unknown.known, false);
  assert.equal(unknown.final, false);
  assert.equal(describeDepositStatus("constructor").known, false);
});

test("the status is read with the token in a header and polling is slow and limited", async () => {
  const hash = "ab".repeat(32);
  let url = "";
  const read = await readDepositStatus({ transferServer: SERVER, token: TOKEN, id: "abc-123", fetchImpl: async (input) => { url = String(input); return json({ transaction: { status: "completed", stellar_transaction_id: hash } }); } });
  assert.ok(read.ok);
  assert.equal(read.status, "completed");
  assert.equal(read.transactionLink, `https://stellar.expert/explorer/testnet/tx/${hash}`);
  assert.ok(!url.includes(TOKEN));
  const bad = await readDepositStatus({ transferServer: SERVER, token: TOKEN, id: "abc-123", fetchImpl: async () => json({ nope: 1 }) });
  assert.ok(!bad.ok && bad.code === "malformed");
  assert.equal(pollDelayMs(0), 5_000);
  assert.equal(pollDelayMs(10), 60_000);
  assert.equal(pollDelayMs(MAX_POLL_ATTEMPTS), null);
});
