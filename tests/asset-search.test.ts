import assert from "node:assert/strict";
import test from "node:test";
import { parseAssetRecord, searchTestnetAssets } from "../src/lib/stellar/asset-search";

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
