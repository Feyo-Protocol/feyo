import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Keypair, MuxedAccount } from "@stellar/stellar-sdk";
import {
  createPayMeProfile,
  MAX_PROFILE_FRAGMENT_LENGTH,
  parsePayMeProfileFragment,
  payMeAssetKey,
  payMePaymentPath,
  payMeProfileFragment,
} from "../src/lib/payments/pay-me-profile";
import {
  createTestnetPaymentRequest,
  parsePaymentRequestFragment,
  paymentRequestFragment,
} from "../src/lib/payments/request";
import {
  checkAccountHomeDomain,
  describeAccountDomainProof,
} from "../src/lib/stellar/asset-domain";

const ACCOUNT = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const OTHER_ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ISSUER = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const MUXED_ACCOUNT = new MuxedAccount(new Account(ACCOUNT, "0"), "77").accountId();
const SYNTHETIC_SECRET = Keypair.random().secret();

function horizonAccount(account: unknown, status = 200): typeof fetch {
  return (async (url: string | URL | Request) => {
    assert.equal(String(url), `https://horizon-testnet.stellar.org/accounts/${ACCOUNT}`);
    return new Response(JSON.stringify(account), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

test("profile links encode and decode in URL fragments with XLM, issued assets, and optional note", async () => {
  const created = createPayMeProfile({
    displayName: "Ada's Testnet Shop",
    address: ACCOUNT,
    assets: ["XLM", { code: "USDC", issuer: ISSUER }],
    note: "Testnet invoices and coffee",
  });
  assert.ok(created.ok);

  const fragment = await payMeProfileFragment(created.profile);
  assert.ok(fragment.startsWith("#profile="));
  assert.ok(fragment.includes("&checksum="));
  assert.ok(!fragment.includes("?"));

  const decoded = await parsePayMeProfileFragment(fragment);
  assert.ok(decoded.ok);
  assert.deepEqual(decoded.profile, created.profile);

  // Paying with XLM opens a normal v1 request link
  const xlmPath = payMePaymentPath(decoded.profile, "native:XLM", "12.5");
  assert.ok(xlmPath.ok);
  assert.ok(xlmPath.href.startsWith("/app/requests#"));
  const xlmReq = parsePaymentRequestFragment(xlmPath.href.slice("/app/requests".length));
  assert.ok(xlmReq.ok);
  assert.equal(xlmReq.request.destination, ACCOUNT);
  assert.equal(xlmReq.request.amount, "12.5");
  assert.equal(xlmReq.request.asset, "XLM");

  // Paying with issued USDC opens a normal v2 request link with exact issuer
  const usdcKey = payMeAssetKey({ code: "USDC", issuer: ISSUER });
  const usdcPath = payMePaymentPath(decoded.profile, usdcKey, "25");
  assert.ok(usdcPath.ok);
  const usdcReq = parsePaymentRequestFragment(usdcPath.href.slice("/app/requests".length));
  assert.ok(usdcReq.ok);
  assert.deepEqual(usdcReq.request.asset, { code: "USDC", issuer: ISSUER });
  assert.equal(usdcReq.request.amount, "25");
});

test("changed, damaged, oversized, or secret-bearing profile links give clear errors", async () => {
  const created = createPayMeProfile({
    displayName: "Demo Shop",
    address: ACCOUNT,
    assets: ["XLM"],
    note: "Hello",
  });
  assert.ok(created.ok);
  const valid = await payMeProfileFragment(created.profile);

  // 1. Changed payload (1 character modified)
  const changed = valid.replace("Demo", "Evil");
  const changedResult = await parsePayMeProfileFragment(changed);
  assert.equal(changedResult.ok, false);
  if (!changedResult.ok) assert.match(changedResult.message, /changed or damaged/i);

  // 2. Damaged checksum / truncated link
  const truncated = valid.slice(0, -4);
  const truncatedResult = await parsePayMeProfileFragment(truncated);
  assert.equal(truncatedResult.ok, false);
  if (!truncatedResult.ok) assert.match(truncatedResult.message, /damaged|unsupported/i);

  // 3. Oversized link (> MAX_PROFILE_FRAGMENT_LENGTH)
  const oversized = "#profile=" + "a".repeat(MAX_PROFILE_FRAGMENT_LENGTH) + "&checksum=" + "0".repeat(64);
  const oversizedResult = await parsePayMeProfileFragment(oversized);
  assert.equal(oversizedResult.ok, false);
  if (!oversizedResult.ok) assert.match(oversizedResult.message, /too large/i);

  // 4. Secret key in display name or note is refused
  const secretName = createPayMeProfile({
    displayName: SYNTHETIC_SECRET,
    address: ACCOUNT,
    assets: ["XLM"],
  });
  assert.equal(secretName.ok, false);
  if (!secretName.ok) assert.match(secretName.message, /secret key/i);

  // 5. Missing assets or bad issuer refused
  assert.equal(
    createPayMeProfile({ displayName: "Shop", address: ACCOUNT, assets: [] }).ok,
    false,
  );
  assert.equal(
    createPayMeProfile({
      displayName: "Shop",
      address: ACCOUNT,
      assets: [{ code: "USDC", issuer: "GBAD" }],
    }).ok,
    false,
  );
});

test("matching domain, wrong domain, unreachable domain, no domain, and punycode each produce a distinct result", async () => {
  // 1. Matching domain -> "this domain lists this account"
  const matched = await checkAccountHomeDomain(ACCOUNT, {
    fetchImpl: horizonAccount({ account_id: ACCOUNT, home_domain: "testanchor.stellar.org" }),
    resolveToml: async () => ({ ACCOUNTS: [OTHER_ACCOUNT, ACCOUNT] }),
  });
  assert.deepEqual(matched, {
    status: "matched",
    domain: "testanchor.stellar.org",
    punycode: false,
  });
  const matchedDesc = describeAccountDomainProof(matched);
  assert.equal(matchedDesc.badge, "this domain lists this account");
  assert.equal(matchedDesc.punycodeWarning, undefined);

  // Muxed address resolves base account for domain check too
  const muxedMatched = await checkAccountHomeDomain(MUXED_ACCOUNT, {
    fetchImpl: horizonAccount({ account_id: ACCOUNT, home_domain: "testanchor.stellar.org" }),
    resolveToml: async () => ({ ACCOUNTS: [ACCOUNT] }),
  });
  assert.equal(muxedMatched.status, "matched");

  // 2. Wrong domain (stellar.toml does not list this account) -> "name not checked"
  const wrong = await checkAccountHomeDomain(ACCOUNT, {
    fetchImpl: horizonAccount({ account_id: ACCOUNT, home_domain: "testanchor.stellar.org" }),
    resolveToml: async () => ({ ACCOUNTS: [OTHER_ACCOUNT] }),
  });
  assert.deepEqual(wrong, {
    status: "not_listed",
    domain: "testanchor.stellar.org",
    punycode: false,
  });
  const wrongDesc = describeAccountDomainProof(wrong);
  assert.equal(wrongDesc.badge, "name not checked");
  assert.match(wrongDesc.statusLabel, /Wrong domain/i);

  // 3. Unreachable domain (fetch error / timeout) -> "name not checked"
  const unreachable = await checkAccountHomeDomain(ACCOUNT, {
    fetchImpl: horizonAccount({ account_id: ACCOUNT, home_domain: "testanchor.stellar.org" }),
    resolveToml: async () => {
      throw new Error("network timeout");
    },
  });
  assert.equal(unreachable.status, "unreachable");
  const unreachableDesc = describeAccountDomainProof(unreachable);
  assert.equal(unreachableDesc.badge, "name not checked");
  assert.match(unreachableDesc.statusLabel, /Unreachable domain/i);

  // 4. No domain -> "name not checked"
  const noDomain = await checkAccountHomeDomain(ACCOUNT, {
    fetchImpl: horizonAccount({ account_id: ACCOUNT }),
    resolveToml: async () => {
      throw new Error("must not fetch toml without home_domain");
    },
  });
  assert.deepEqual(noDomain, { status: "no_domain" });
  const noDomainDesc = describeAccountDomainProof(noDomain);
  assert.equal(noDomainDesc.badge, "name not checked");
  assert.match(noDomainDesc.statusLabel, /No home domain/i);

  // All 4 status labels and descriptions are strictly distinct
  const labels = new Set([
    matchedDesc.statusLabel,
    wrongDesc.statusLabel,
    unreachableDesc.statusLabel,
    noDomainDesc.statusLabel,
  ]);
  assert.equal(labels.size, 4);

  // 5. Lookalike punycode domain emits warning
  const punycodeResult = await checkAccountHomeDomain(ACCOUNT, {
    fetchImpl: horizonAccount({ account_id: ACCOUNT, home_domain: "xn--exmple-cua.com" }),
    allowDomain: () => true,
    resolveToml: async () => ({ ACCOUNTS: [ACCOUNT] }),
  });
  assert.equal(punycodeResult.status, "matched");
  if (punycodeResult.status === "matched") {
    assert.equal(punycodeResult.punycode, true);
  }
  const punycodeDesc = describeAccountDomainProof(punycodeResult);
  assert.ok(punycodeDesc.punycodeWarning);
  assert.match(punycodeDesc.punycodeWarning, /punycode|xn--/i);
});

test("old v1, v2, and v3 payment request links continue to work unchanged", () => {
  const v1 = createTestnetPaymentRequest(ACCOUNT, "3.5");
  assert.ok(v1.ok);
  const v1Parsed = parsePaymentRequestFragment(paymentRequestFragment(v1.request));
  assert.ok(v1Parsed.ok);
  assert.equal(v1Parsed.request.asset, "XLM");

  const v2 = createTestnetPaymentRequest(ACCOUNT, "10", { code: "USDC", issuer: ISSUER });
  assert.ok(v2.ok);
  const v2Parsed = parsePaymentRequestFragment(paymentRequestFragment(v2.request));
  assert.ok(v2Parsed.ok);
  assert.deepEqual(v2Parsed.request.asset, { code: "USDC", issuer: ISSUER });

  const v3 = createTestnetPaymentRequest(ACCOUNT, "2", "XLM", {
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
  assert.ok(v3.ok);
  const v3Parsed = parsePaymentRequestFragment(paymentRequestFragment(v3.request));
  assert.ok(v3Parsed.ok);
  assert.equal(v3Parsed.request.expiresAt, "2027-01-01T00:00:00.000Z");
});
