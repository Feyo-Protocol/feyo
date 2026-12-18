import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendPage,
  classifyPaymentRecord,
  fetchIncomingPayments,
  matchesAmountAndAsset,
  parseIncomingPaymentPage,
  type IncomingPayment,
} from "../src/lib/stellar/incoming-payments";

// Synthetic Testnet public keys; fixtures only, no live network.
const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SENDER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const ISSUER = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const OTHER_ISSUER = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

let next = 1000;
function payment(overrides: Record<string, unknown> = {}) {
  const id = String(next--);
  return {
    id, paging_token: id, type: "payment", transaction_successful: true,
    transaction_hash: id.padStart(64, "a"), from: SENDER, to: ACCOUNT, amount: "10.0000000",
    asset_type: "native", created_at: "2026-12-18T10:00:00Z", ...overrides,
  };
}
const usdc = (issuer = ISSUER, amount = "25.5000000") => payment({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: issuer, amount });
const page = (records: unknown[]) => ({ _embedded: { records } });

test("parses incoming payments strictly with exact asset identity and string amounts", () => {
  const record = usdc();
  const parsed = parseIncomingPaymentPage(page([record]), ACCOUNT);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.value.payments, [{
    operationId: record.id, pagingToken: record.id, transactionHash: record.transaction_hash, from: SENDER, to: ACCOUNT,
    amount: "25.5000000", asset: { type: "issued", code: "USDC", issuer: ISSUER }, createdAt: "2026-12-18T10:00:00Z",
  }]);
  assert.equal(typeof parsed.value.payments[0].amount, "string");
  assert.equal(parsed.value.nextCursor, record.id);
});

test("counts left-out and malformed records without hiding valid ones", () => {
  const good = payment();
  const parsed = parseIncomingPaymentPage(page([
    payment({ from: ACCOUNT, to: SENDER }),
    payment({ type: "path_payment_strict_send" }), payment({ type: "path_payment_strict_receive" }),
    payment({ type: "create_account" }), payment({ transaction_successful: false }), payment({ type: "change_trust" }),
    payment({ amount: "1e3" }), payment({ amount: 10 }), payment({ transaction_hash: "nothex" }),
    payment({ asset_type: "credit_alphanum4", asset_code: "USDC" }), payment({ asset_type: "credit_alphanum4", asset_code: "TOOLONG", asset_issuer: ISSUER }),
    payment({ to: "GBAD" }), payment({ to: SENDER }), payment({ paging_token: "other" }), payment({ created_at: "yesterday" }),
    "junk", null,
    good,
  ]), ACCOUNT);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.value.payments.map((p) => p.operationId), [good.id]);
  assert.deepEqual(parsed.value.leftOut, { outgoing: 1, path_payment: 2, create_account: 1, failed: 1, other: 1, malformed: 11 });
  assert.equal(parsed.value.nextCursor, good.id, "the cursor follows the last record read, including left-out ones");
  assert.equal(classifyPaymentRecord(payment({ from: ACCOUNT, to: ACCOUNT }), ACCOUNT).kind, "outgoing");
  assert.equal(parseIncomingPaymentPage({ records: [] }, ACCOUNT).ok, false);
  const empty = parseIncomingPaymentPage(page([]), ACCOUNT);
  assert.ok(empty.ok);
  assert.equal(empty.value.nextCursor, null);
});

test("cursor pages continue with older records, so new arrivals cause no duplicates or gaps", async () => {
  // Ledger history, newest first. A new payment arrives between the first and second request.
  const history = Array.from({ length: 5 }, () => payment());
  const arrivals = payment({ id: "2000", paging_token: "2000", transaction_hash: "b".repeat(64) });
  const requests: string[] = [];
  let served = 0;
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    requests.push(url.search);
    assert.equal(url.pathname, `/accounts/${ACCOUNT}/payments`);
    assert.equal(url.searchParams.get("order"), "desc");
    const visible = served++ === 0 ? history : [arrivals, ...history];
    const cursor = url.searchParams.get("cursor");
    const start = cursor ? visible.findIndex((r) => r.paging_token === cursor) + 1 : 0;
    return new Response(JSON.stringify(page(visible.slice(start, start + Number(url.searchParams.get("limit"))))), { status: 200 });
  }) as typeof fetch;

  const first = await fetchIncomingPayments(ACCOUNT, { fetchImpl, limit: 2 });
  assert.ok(first.ok);
  let list = appendPage(null, first.value);
  const second = await fetchIncomingPayments(ACCOUNT, { fetchImpl, limit: 2, cursor: list.nextCursor ?? undefined });
  assert.ok(second.ok);
  list = appendPage(list, second.value);
  const third = await fetchIncomingPayments(ACCOUNT, { fetchImpl, limit: 2, cursor: list.nextCursor ?? undefined });
  assert.ok(third.ok);
  list = appendPage(list, third.value);
  assert.deepEqual(list.payments.map((p) => p.operationId), history.map((r) => r.id));
  assert.match(requests[1], /cursor=/);
  // Re-appending an overlapping page never duplicates.
  assert.equal(appendPage(list, second.value).payments.length, 5);
});

test("Horizon states: unfunded, rate limited, unavailable, malformed and invalid input", async () => {
  const respond = (status: number, body = "{}") => (async () => new Response(body, { status })) as typeof fetch;
  assert.equal((await fetchIncomingPayments(ACCOUNT, { fetchImpl: respond(404) })).ok === false && "unfunded_account", "unfunded_account");
  const codes = await Promise.all([
    fetchIncomingPayments(ACCOUNT, { fetchImpl: respond(404) }),
    fetchIncomingPayments(ACCOUNT, { fetchImpl: respond(429) }),
    fetchIncomingPayments(ACCOUNT, { fetchImpl: respond(503) }),
    fetchIncomingPayments(ACCOUNT, { fetchImpl: (async () => { throw new TypeError("offline"); }) as typeof fetch }),
    fetchIncomingPayments(ACCOUNT, { fetchImpl: respond(200, "not json") }),
    fetchIncomingPayments(ACCOUNT, { fetchImpl: respond(200, "{}") }),
    fetchIncomingPayments("GBAD"),
    fetchIncomingPayments(ACCOUNT, { cursor: "x&order=asc", fetchImpl: respond(200) }),
  ]);
  assert.deepEqual(codes.map((r) => (r.ok ? "ok" : r.error.code)),
    ["unfunded_account", "rate_limited", "unavailable", "unavailable", "malformed_response", "malformed_response", "invalid_address", "invalid_address"]);
});

test("matching needs the exact amount and the exact code AND issuer", () => {
  const parsed = parseIncomingPaymentPage(page([usdc(), usdc(OTHER_ISSUER), usdc(ISSUER, "25.5000001"), payment({ amount: "25.5000000" }), usdc()]), ACCOUNT);
  assert.ok(parsed.ok);
  const [exact, lookalike, offByOne, native, duplicate] = parsed.value.payments as IncomingPayment[];
  const filter = { asset: { type: "issued" as const, code: "USDC", issuer: ISSUER }, amount: "25.50" };
  assert.equal(matchesAmountAndAsset(exact, filter), true);
  assert.equal(matchesAmountAndAsset(duplicate, filter), true, "two matching payments must both match");
  assert.equal(matchesAmountAndAsset(lookalike, filter), false);
  assert.equal(matchesAmountAndAsset(offByOne, filter), false);
  assert.equal(matchesAmountAndAsset(native, filter), false);
  assert.equal(matchesAmountAndAsset(native, { asset: { type: "native", code: "XLM" }, amount: "25.5" }), true);
  assert.equal(matchesAmountAndAsset(exact, { ...filter, asset: { ...filter.asset, code: "usdc" } }), false);
  assert.equal(matchesAmountAndAsset(exact, { ...filter, amount: "abc" }), false);
});

test("incoming reads time out even when fetch or the body ignores abort", { timeout: 1000 }, async () => {
  for (const phase of ["fetch", "body"]) {
    let observedSignal: AbortSignal | null | undefined;
    const result = await fetchIncomingPayments(ACCOUNT, {
      timeoutMs: 5,
      fetchImpl: (async (_input, init) => {
        observedSignal = init?.signal;
        if (phase === "fetch") return new Promise<Response>(() => {});
        const response = new Response("{}");
        response.json = () => new Promise(() => {});
        return response;
      }) as typeof fetch,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.code, "unavailable");
      assert.match(result.error.message, /timed out/);
    }
    assert.equal(observedSignal?.aborted, true);
  }
});

test("incoming cancellation finishes a stalled read and a pre-cancelled read makes no request", { timeout: 1000 }, async () => {
  const controller = new AbortController();
  let calls = 0;
  const fetchImpl = (async () => { calls++; return new Promise<Response>(() => {}); }) as typeof fetch;
  const pending = fetchIncomingPayments(ACCOUNT, { fetchImpl, signal: controller.signal });
  controller.abort();
  const result = await pending;
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error.message, /cancelled/);
  await fetchIncomingPayments(ACCOUNT, { fetchImpl, signal: controller.signal });
  assert.equal(calls, 1);
});
