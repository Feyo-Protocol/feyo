import assert from "node:assert/strict";
import test from "node:test";
import { parseAssetRecord, readIssuerDetails, searchTestnetAssets } from "../src/lib/stellar/asset-search";

const issuer = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const asset = {
  asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: issuer, paging_token: "fixture",
  accounts: { authorized: 3, authorized_to_maintain_liabilities: 2, unauthorized: 1 },
  flags: { auth_revocable: true },
};

test("parses exact issued identities, accounts and unknown flags", () => {
  const parsed = parseAssetRecord(asset, "USDC", issuer);
  assert.ok(parsed);
  assert.equal(parsed.accounts, 6);
  assert.equal(parsed.canFreeze, true);
  assert.equal(parsed.immutableFlags, null);
  assert.equal(parseAssetRecord(asset, "usdc"), null);
  assert.equal(parseAssetRecord({ ...asset, asset_issuer: "bad" }, "USDC"), null);
});

test("uses a bounded canonical Testnet query and reports throttling", async () => {
  const response = await searchTestnetAssets("USDC", issuer, "cursor", undefined, async (url) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.origin, "https://horizon-testnet.stellar.org");
    assert.equal(parsed.searchParams.get("cursor"), "cursor");
    assert.equal(parsed.searchParams.get("asset_issuer"), issuer);
    return new Response(null, { status: 429 });
  });
  assert.ok(!response.ok);
  assert.match(response.message, /rate-limited/);
});

test("issuer facts retain successful reads when the other lookup fails", async () => {
  const created = "2026-12-01T12:00:00.000Z";
  const historyOnly = await readIssuerDetails(issuer, undefined, async url => {
    return String(url).includes("/transactions?")
      ? Response.json({ _embedded: { records: [{ created_at: created }] } })
      : new Response(null, { status: 503 });
  });
  assert.deepEqual(historyOnly, { domain: null, firstTransaction: created, issuance: null });
  const accountOnly = await readIssuerDetails(issuer, undefined, async url => {
    return String(url).includes("/transactions?")
      ? new Response(null, { status: 503 })
      : Response.json({ account_id: issuer, home_domain: "issuer.example", thresholds: { med_threshold: 1 }, signers: [{ weight: 1 }] });
  });
  assert.equal(accountOnly.domain, "issuer.example");
  assert.equal(accountOnly.firstTransaction, null);
  assert.match(accountOnly.issuance ?? "", /signer access is unknown/);
});

test("search distinguishes invalid input, empty pages, invalid records and unavailable providers", async () => {
  let reads = 0;
  const invalid = await searchTestnetAssets("bad code", undefined, undefined, undefined, async () => {
    reads++;
    return Response.json({});
  });
  assert.equal(invalid.ok, false);
  assert.equal(reads, 0);
  const empty = await searchTestnetAssets("USDC", undefined, undefined, undefined,
    async () => Response.json({ _embedded: { records: [] } }));
  assert.ok(empty.ok);
  assert.deepEqual(empty.assets, []);
  const malformed = await searchTestnetAssets("USDC", undefined, undefined, undefined,
    async () => Response.json({ _embedded: { records: [{ ...asset, asset_issuer: "bad" }] } }));
  assert.ok(!malformed.ok);
  assert.match(malformed.message, /invalid asset record/);
  const unavailable = await searchTestnetAssets("USDC", undefined, undefined, undefined,
    async () => new Response(null, { status: 503 }));
  assert.ok(!unavailable.ok);
  assert.match(unavailable.message, /unavailable/);
});
