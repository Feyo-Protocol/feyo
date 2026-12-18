import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateClaimCondition, fetchTestnetClaimableBalances, parseClaimableBalance } from "../src/lib/stellar/claimable-balances";

const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SPONSOR = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const CREATED = "2026-12-18T00:00:00Z";
const CREATED_SECONDS = BigInt(Date.parse(CREATED) / 1000);
const fixture = (predicate: unknown) => ({
  id: ("00000000" + "a".repeat(64)), paging_token: "12345-" + ("00000000" + "a".repeat(64)), amount: "10.0000000", asset: "native",
  sponsor: SPONSOR, created_at: CREATED, claimants: [{ destination: ACCOUNT, predicate }],
});

test("all claim predicates obey strict boundary seconds", () => {
  assert.equal(evaluateClaimCondition({ unconditional: true }, CREATED, CREATED_SECONDS).state, "can_claim_now");
  assert.equal(evaluateClaimCondition({ abs_before: (CREATED_SECONDS + BigInt("10")).toString() }, CREATED, CREATED_SECONDS + BigInt("9")).state, "can_claim_now");
  assert.equal(evaluateClaimCondition({ abs_before: (CREATED_SECONDS + BigInt("10")).toString() }, CREATED, CREATED_SECONDS + BigInt("10")).state, "expired");
  assert.equal(evaluateClaimCondition({ rel_before: "10" }, CREATED, CREATED_SECONDS + BigInt("9")).state, "can_claim_now");
  assert.equal(evaluateClaimCondition({ rel_before: "10" }, CREATED, CREATED_SECONDS + BigInt("10")).state, "expired");
  const after = { not: { abs_before: (CREATED_SECONDS + BigInt("10")).toString() } };
  assert.deepEqual(evaluateClaimCondition(after, CREATED, CREATED_SECONDS + BigInt("9")), { state: "can_claim_from", timestamp: (CREATED_SECONDS + BigInt("10")).toString() });
  assert.equal(evaluateClaimCondition(after, CREATED, CREATED_SECONDS + BigInt("10")).state, "can_claim_now");
  const between = { and: [after, { abs_before: (CREATED_SECONDS + BigInt("20")).toString() }] };
  assert.equal(evaluateClaimCondition(between, CREATED, CREATED_SECONDS + BigInt("9")).state, "can_claim_from");
  assert.equal(evaluateClaimCondition(between, CREATED, CREATED_SECONDS + BigInt("10")).state, "can_claim_now");
  assert.equal(evaluateClaimCondition(between, CREATED, CREATED_SECONDS + BigInt("20")).state, "expired");
  assert.equal(evaluateClaimCondition({ or: [{ rel_before: "10" }, after] }, CREATED, CREATED_SECONDS + BigInt("11")).state, "can_claim_now");
  assert.equal(evaluateClaimCondition({ mystery: true }, CREATED, CREATED_SECONDS).state, "not_supported");
});

test("parser rejects other claimants, invalid asset identities and malformed conditions", () => {
  assert.ok(parseClaimableBalance(fixture({ unconditional: true }), ACCOUNT));
  assert.equal(parseClaimableBalance({ ...fixture({ unconditional: true }), claimants: [{ destination: SPONSOR, predicate: { unconditional: true } }] }, ACCOUNT), null);
  assert.equal(parseClaimableBalance({ ...fixture({ unconditional: true }), asset: "FAKE:bad" }, ACCOUNT), null);
});

test("fetch is locked to Testnet, validates pagination and refuses malformed pages", async () => {
  const requested: string[] = [];
  const fetchImpl = (async (url: string) => {
    requested.push(url);
    return new Response(JSON.stringify({ _embedded: { records: [fixture({ unconditional: true })] } }), { status: 200 });
  }) as typeof fetch;
  const result = await fetchTestnetClaimableBalances(ACCOUNT, { fetchImpl });
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.value.balances.length, 1);
    assert.equal(result.value.nextCursor, null);
  }
  assert.match(requested[0], /^https:\/\/horizon-testnet\.stellar\.org\/claimable_balances\?/);
  assert.ok(requested[0].includes("claimant=" + ACCOUNT));
  assert.equal((await fetchTestnetClaimableBalances(ACCOUNT, { cursor: "../evil", fetchImpl })).ok, false);
});

test("Horizon ISO absolute cutoff plus epoch is exact and relative without creation cannot be claimed", () => {
  const cutoff = CREATED_SECONDS + BigInt(10);
  const condition = { abs_before: new Date(Number(cutoff) * 1000).toISOString().replace(".000", ""), abs_before_epoch: String(cutoff) };
  assert.equal(evaluateClaimCondition(condition, null, cutoff - BigInt(1)).state, "can_claim_now");
  assert.equal(evaluateClaimCondition(condition, null, cutoff).state, "expired");
  assert.equal(evaluateClaimCondition({ ...condition, abs_before_epoch: "1" }, null, cutoff).state, "not_supported");
  assert.equal(evaluateClaimCondition({ rel_before: "10" }, null, cutoff).state, "not_supported");
  assert.equal(evaluateClaimCondition({ unconditional: false }, null, cutoff).state, "not_supported");
});

test("claimable balance pages preserve opaque Horizon cursor and reject repeated records", async () => {
  const all = Array.from({ length: 21 }, (_, index) => {
    const id = "00000000" + index.toString(16).padStart(64, "0");
    return { ...fixture({ unconditional: true }), id, paging_token: "12345-" + id };
  });
  const fetchImpl = (async (url: string) => {
    const cursor = new URL(url).searchParams.get("cursor");
    const start = cursor ? all.findIndex(r => r.paging_token === cursor) + 1 : 0;
    return new Response(JSON.stringify({ _embedded: { records: all.slice(start, start + 20) } }));
  }) as typeof fetch;
  const first = await fetchTestnetClaimableBalances(ACCOUNT, { fetchImpl });
  assert.ok(first.ok);
  assert.equal(first.value.balances.length, 20);
  assert.equal(first.value.nextCursor, all[19].paging_token);
  const second = await fetchTestnetClaimableBalances(ACCOUNT, { fetchImpl, cursor: first.value.nextCursor! });
  assert.ok(second.ok);
  assert.equal(second.value.balances.length, 1);
  assert.equal(second.value.nextCursor, null);
});
