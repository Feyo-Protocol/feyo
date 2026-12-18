import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateClaimCondition, fetchTestnetClaimableBalances, parseClaimableBalance } from "../src/lib/stellar/claimable-balances";

const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SPONSOR = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const CREATED = "2026-12-18T00:00:00Z";
const CREATED_SECONDS = BigInt(Date.parse(CREATED) / 1000);
const fixture = (predicate: unknown) => ({
  id: "a".repeat(72), paging_token: "12345-" + "a".repeat(72), amount: "10.0000000", asset: "native",
  sponsor: SPONSOR, created_at: CREATED, claimants: [{ destination: ACCOUNT, predicate }],
});

test("all claim predicates obey strict boundary seconds", () => {
  assert.equal(evaluateClaimCondition({ unconditional: true }, CREATED, CREATED_SECONDS).state, "can_claim_now");
  assert.equal(evaluateClaimCondition({ abs_before: (CREATED_SECONDS + 10n).toString() }, CREATED, CREATED_SECONDS + 9n).state, "can_claim_now");
  assert.equal(evaluateClaimCondition({ abs_before: (CREATED_SECONDS + 10n).toString() }, CREATED, CREATED_SECONDS + 10n).state, "expired");
  assert.equal(evaluateClaimCondition({ rel_before: "10" }, CREATED, CREATED_SECONDS + 9n).state, "can_claim_now");
  assert.equal(evaluateClaimCondition({ rel_before: "10" }, CREATED, CREATED_SECONDS + 10n).state, "expired");
  const after = { not: { abs_before: (CREATED_SECONDS + 10n).toString() } };
  assert.deepEqual(evaluateClaimCondition(after, CREATED, CREATED_SECONDS + 9n), { state: "can_claim_from", timestamp: (CREATED_SECONDS + 10n).toString() });
  assert.equal(evaluateClaimCondition(after, CREATED, CREATED_SECONDS + 10n).state, "can_claim_now");
  const between = { and: [after, { abs_before: (CREATED_SECONDS + 20n).toString() }] };
  assert.equal(evaluateClaimCondition(between, CREATED, CREATED_SECONDS + 9n).state, "can_claim_from");
  assert.equal(evaluateClaimCondition(between, CREATED, CREATED_SECONDS + 10n).state, "can_claim_now");
  assert.equal(evaluateClaimCondition(between, CREATED, CREATED_SECONDS + 20n).state, "expired");
  assert.equal(evaluateClaimCondition({ or: [{ rel_before: "10" }, after] }, CREATED, CREATED_SECONDS + 11n).state, "can_claim_now");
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
