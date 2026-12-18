import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkAssetDomain,
  describeAssetDomainResult,
  hasPunycodeLabel,
  isAcceptableHomeDomain,
  listsExactAsset,
  type AssetDomainResult,
} from "../src/lib/stellar/asset-domain";

// Synthetic Testnet public keys; never secret keys. Fixtures only, no live network.
const ISSUER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const OTHER_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function horizon(account: unknown, status = 200): typeof fetch {
  return (async (url: string | URL | Request) => {
    assert.equal(String(url), `https://horizon-testnet.stellar.org/accounts/${ISSUER}`);
    return new Response(JSON.stringify(account), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

const account = (home_domain?: unknown) => ({ account_id: ISSUER, ...(home_domain === undefined ? {} : { home_domain }) });
const toml = (body: string) => `NETWORK_PASSPHRASE="Test SDF Network ; September 2015"\n${body}`;

/** Runs the real SDK stellar.toml resolver against a stubbed global fetch. */
async function withToml(body: string | Error, run: (requests: string[]) => Promise<void>, init: ResponseInit = { status: 200 }) {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    requests.push(String(url instanceof Request ? url.url : url));
    if (body instanceof Error) throw body;
    return new Response(body, init);
  }) as typeof fetch;
  try { await run(requests); } finally { globalThis.fetch = original; }
}

test("linked requires both directions: issuer names the domain and the domain lists the exact code and issuer", async () => {
  await withToml(toml(`[[CURRENCIES]]\ncode="USDC"\nissuer="${ISSUER}"\n`), async (requests) => {
    const result = await checkAssetDomain("USDC", ISSUER, { fetchImpl: horizon(account("example.com")) });
    assert.deepEqual(result, { status: "linked", domain: "example.com" });
    assert.deepEqual(requests, ["https://example.com/.well-known/stellar.toml"]);
  });
});

test("same code with another issuer, another code, or a missing CURRENCIES list is not listed", async () => {
  for (const body of [
    `[[CURRENCIES]]\ncode="USDC"\nissuer="${OTHER_ISSUER}"\n`,
    `[[CURRENCIES]]\ncode="usdc"\nissuer="${ISSUER}"\n`,
    `[[CURRENCIES]]\ncode="USDC"\n`,
    `[DOCUMENTATION]\nORG_NAME="Example"\n`,
  ]) {
    await withToml(toml(body), async () => {
      assert.deepEqual(await checkAssetDomain("USDC", ISSUER, { fetchImpl: horizon(account("example.com")) }), { status: "not_listed", domain: "example.com" }, body);
    });
  }
});

test("no home domain and missing issuer are reported without fetching any file", async () => {
  const resolveToml = async () => { throw new Error("must not fetch"); };
  assert.deepEqual(await checkAssetDomain("USDC", ISSUER, { fetchImpl: horizon(account()), resolveToml }), { status: "no_domain" });
  assert.deepEqual(await checkAssetDomain("USDC", ISSUER, { fetchImpl: horizon(account("")), resolveToml }), { status: "no_domain" });
  assert.deepEqual(await checkAssetDomain("USDC", ISSUER, { fetchImpl: horizon({}, 404), resolveToml }), { status: "issuer_not_found" });
});

test("invalid or lookalike-capable domains are validated before any URL is built", async () => {
  for (const domain of ["localhost", "127.0.0.1", "example.com:8443", "example.com/evil", "user@example.com", "Example.com",
    "exa mple.com", "-example.com", "example-.com", "example..com", ".example.com", "example.com.", "exаmple.com", "example.c0m", "ex\u200bample.com", 42, null]) {
    assert.equal(isAcceptableHomeDomain(domain), false, String(domain));
    const result = await checkAssetDomain("USDC", ISSUER, { fetchImpl: horizon(account(domain)), resolveToml: async () => { throw new Error("must not fetch"); } });
    assert.equal(result.status, "malformed", String(domain));
    assert.equal("domain" in result, false, "an invalid domain is never echoed as if it were checked");
  }
  assert.equal(isAcceptableHomeDomain("xn--exmple-cua.com"), true);
  assert.equal(hasPunycodeLabel("xn--exmple-cua.com"), true);
  assert.equal(hasPunycodeLabel("example.com"), false);
});

test("oversized, invalid or unexpected files are malformed; unreachable files are 'could not check'", async () => {
  const fetchImpl = horizon(account("example.com"));
  await withToml("A".repeat(100 * 1024 + 1), async () => {
    const result = await checkAssetDomain("USDC", ISSUER, { fetchImpl });
    assert.equal(result.status, "malformed");
    assert.match((result as { reason: string }).reason, /100 KB/);
  });
  await withToml("[[CURRENCIES]\ncode=", async () => {
    assert.equal((await checkAssetDomain("USDC", ISSUER, { fetchImpl })).status, "malformed");
  });
  await withToml(toml(`CURRENCIES="USDC"\n`), async () => {
    assert.equal((await checkAssetDomain("USDC", ISSUER, { fetchImpl })).status, "malformed");
  });
  await withToml("not found", async () => {
    assert.deepEqual(await checkAssetDomain("USDC", ISSUER, { fetchImpl }), { status: "unavailable", domain: "example.com", reason: "The stellar.toml file could not be downloaded over HTTPS in time." });
  }, { status: 404 });
  await withToml(new TypeError("fetch failed"), async () => {
    assert.equal((await checkAssetDomain("USDC", ISSUER, { fetchImpl })).status, "unavailable");
  });
  await withToml("", async () => {
    assert.equal((await checkAssetDomain("USDC", ISSUER, { fetchImpl })).status, "unavailable");
  }, { status: 302, headers: { Location: "https://elsewhere.example/.well-known/stellar.toml" } });
  const down = (async () => { throw new TypeError("offline"); }) as typeof fetch;
  assert.equal((await checkAssetDomain("USDC", ISSUER, { fetchImpl: down })).status, "unavailable");
  assert.equal((await checkAssetDomain("USDC", ISSUER, { fetchImpl: horizon({}, 429) })).status, "unavailable");
  assert.equal((await checkAssetDomain("USDC", ISSUER, { fetchImpl: horizon({ account_id: OTHER_ISSUER, home_domain: "example.com" }) })).status, "malformed");
});

test("HTML in TOML fields is only compared, never returned for display", async () => {
  const body = toml(`[[CURRENCIES]]\ncode="<img src=x onerror=alert(1)>"\nissuer="${ISSUER}"\nname="<script>alert(1)</script>"\n[[CURRENCIES]]\ncode="USDC"\nissuer="${ISSUER}"\ndesc="<b>official</b>"\n`);
  await withToml(body, async () => {
    const result = await checkAssetDomain("USDC", ISSUER, { fetchImpl: horizon(account("example.com")) });
    assert.deepEqual(result, { status: "linked", domain: "example.com" });
    assert.doesNotMatch(JSON.stringify(describeAssetDomainResult(result, "USDC")), /[<>]|script|img|<b>/i);
  });
  assert.deepEqual(listsExactAsset({ CURRENCIES: [{ code: "USDC", issuer: ISSUER }, "junk", null] }, "USDC", ISSUER), { ok: true, listed: true });
});

test("a cancelled check reports cancelled, including when the answer arrives late", async () => {
  const before = new AbortController();
  before.abort();
  assert.deepEqual(await checkAssetDomain("USDC", ISSUER, { signal: before.signal, fetchImpl: horizon(account("example.com")) }), { status: "cancelled" });
  const late = new AbortController();
  const result = await checkAssetDomain("USDC", ISSUER, {
    signal: late.signal,
    fetchImpl: horizon(account("example.com")),
    resolveToml: async () => { late.abort(); return { CURRENCIES: [{ code: "USDC", issuer: ISSUER }] }; },
  });
  assert.deepEqual(result, { status: "cancelled" });
});

test("every result has neutral, colour-independent text that never claims safety or verification", () => {
  const results: AssetDomainResult[] = [
    { status: "linked", domain: "example.com" }, { status: "not_listed", domain: "example.com" }, { status: "no_domain" },
    { status: "issuer_not_found" }, { status: "unavailable", reason: "Down." }, { status: "malformed", reason: "Bad." }, { status: "cancelled" },
  ];
  const titles = results.map((result) => describeAssetDomainResult(result, "USDC").title);
  assert.deepEqual(titles, ["Listed by example.com", "Not listed by example.com", "No home domain", "Issuer account not found", "Could not check", "Could not read the published information", "Check cancelled"]);
  for (const result of results) {
    const { title, detail } = describeAssetDomainResult(result, "USDC");
    assert.doesNotMatch(title, /verified|safe|official|trusted/i);
    assert.doesNotMatch(detail.replace(/does not mean the asset is safe or official/, ""), /verified|\bsafe\b|official|trusted/i);
  }
  assert.match(describeAssetDomainResult(results[4], "USDC").detail, /not a failed check/);
  assert.equal(describeAssetDomainResult({ status: "linked", domain: "example.com" }, "USDC").detail.includes("does not mean the asset is safe or official"), true);
});

test("invalid inputs are refused before any request", async () => {
  const fetchImpl = (async () => { throw new Error("must not fetch"); }) as typeof fetch;
  assert.equal((await checkAssetDomain("", ISSUER, { fetchImpl })).status, "malformed");
  assert.equal((await checkAssetDomain("USDC", "GBAD", { fetchImpl })).status, "malformed");
});
