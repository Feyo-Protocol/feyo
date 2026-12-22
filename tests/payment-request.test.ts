import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createTestnetPaymentRequest,
  formatRequestTimeLeft,
  isRequestExpired,
  parsePaymentRequestFragment,
  paymentRequestFragment,
} from "../src/lib/payments/request";

const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const valid = `#v=1&network=testnet&asset=XLM&to=${destination}&amount=1.8700001`;

test("request links preserve recipient and seven-decimal amount without payment authority", () => {
  const parsed = parsePaymentRequestFragment(valid);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.request, { network: "testnet", asset: "XLM", destination, amount: "1.8700001" });
  assert.equal(paymentRequestFragment(parsed.request), valid);
  const canonical = createTestnetPaymentRequest(destination, "1.0000000");
  assert.ok(canonical.ok);
  assert.equal(canonical.request.amount, "1");
});

test("request parser rejects ambiguity, unsupported authority, networks and malformed input", () => {
  for (const invalid of ["", valid.slice(1), valid + "&to=" + destination, valid + "&status=verified", valid + "&xdr=anything",
    valid.replace("v=1", "v=2"), valid.replace("testnet", "mainnet"), valid.replace("XLM", "USDC"),
    valid.replace(destination, "invalid"), valid.replace("1.8700001", "0"), valid.replace("1.8700001", "1e3"),
    valid.replace("1.8700001", "1.00000001"), valid.replace("&asset=XLM", ""), valid + "&issuer=Ganything",
    valid.replace("1.8700001", "%xx"), "#" + "a".repeat(513)]) {
    assert.equal(parsePaymentRequestFragment(invalid).ok, false, invalid);
  }
  assert.equal(createTestnetPaymentRequest(destination, "-1").ok, false);
});

const issuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const otherIssuer = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const v2 = `#v=2&network=testnet&code=USDC&issuer=${issuer}&to=${destination}&amount=25.5`;

test("version 2 links carry an exact issued asset and round-trip", () => {
  const parsed = parsePaymentRequestFragment(v2);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.request, { network: "testnet", asset: { code: "USDC", issuer }, destination, amount: "25.5" });
  assert.equal(paymentRequestFragment(parsed.request), v2);
  const created = createTestnetPaymentRequest(destination, "0.0000001", { code: "abc123DEF456", issuer });
  assert.ok(created.ok);
  const fragment = paymentRequestFragment(created.request);
  assert.match(fragment, /^#v=2&/);
  assert.deepEqual(parsePaymentRequestFragment(fragment), created);
  // Native requests still produce version 1 links, byte for byte.
  const native = createTestnetPaymentRequest(destination, "1.8700001");
  assert.ok(native.ok);
  assert.equal(paymentRequestFragment(native.request), valid);
});

test("version 2 keeps the issuer: same code with another issuer is a different request", () => {
  const parsed = parsePaymentRequestFragment(v2.replace(issuer, otherIssuer));
  assert.ok(parsed.ok);
  assert.notDeepEqual(parsed.request.asset, { code: "USDC", issuer });
  const lower = parsePaymentRequestFragment(v2.replace("USDC", "usdc"));
  assert.ok(lower.ok);
  assert.deepEqual(lower.request.asset, { code: "usdc", issuer }, "codes are case-sensitive and never normalised");
});

test("version 2 rejects unknown versions, missing, duplicate or extra fields, invalid codes and issuers and oversized links", () => {
  for (const invalid of [
    v2.replace("v=2", "v=3"), v2.replace("v=2", "v=02"), v2 + "&v=2", v2.replace("testnet", "public"),
    v2.replace(`&issuer=${issuer}`, ""), v2.replace("&code=USDC", ""), v2.replace(`&to=${destination}`, ""), v2.replace("&amount=25.5", ""),
    v2 + `&issuer=${issuer}`, v2 + "&code=USDC", v2 + "&asset=XLM", v2 + "&status=paid", v2 + "&memo=x",
    v2.replace("USDC", ""), v2.replace("USDC", "USDC0123456789"), v2.replace("USDC", "US-DC"), v2.replace("USDC", "US%20DC"),
    v2.replace("USDC", "XLM"), v2.replace("USDC", "xlm"), v2.replace("USDC", "%E2%82%AC"),
    v2.replace(issuer, "invalid"), v2.replace(issuer, issuer.toLowerCase()), v2.replace(issuer, issuer.slice(0, -1) + "A"),
    v2.replace(issuer, "SB" + issuer.slice(2)), v2.replace(issuer, "C" + issuer.slice(1)),
    v2.replace("25.5", "0"), v2.replace("25.5", "1.00000001"), v2.replace("25.5", "-1"),
    v2 + "&pad=" + "a".repeat(512), "#" + v2.slice(1).replace("&", "&&"),
  ]) {
    assert.equal(parsePaymentRequestFragment(invalid).ok, false, invalid);
  }
  assert.equal(createTestnetPaymentRequest(destination, "1", { code: "USDC", issuer: "G" }).ok, false);
  assert.throws(() => paymentRequestFragment({ destination, amount: "1", network: "testnet", asset: { code: "", issuer } }));
});

test("version 3 links support optional expiry for native XLM and issued assets", () => {
  const expiresAt = "2030-01-01T00:00:00.000Z";
  const expiresSec = String(Math.floor(Date.parse(expiresAt) / 1000));
  const native = createTestnetPaymentRequest(destination, "10.5", "XLM", { expiresAt });
  assert.ok(native.ok);
  assert.equal(native.request.expiresAt, expiresAt);
  const nativeFrag = paymentRequestFragment(native.request);
  assert.equal(nativeFrag, `#v=3&network=testnet&asset=XLM&to=${destination}&amount=10.5&expires=${expiresSec}`);
  assert.deepEqual(parsePaymentRequestFragment(nativeFrag), native);

  const issued = createTestnetPaymentRequest(destination, "25.5", { code: "USDC", issuer }, { expiresAt });
  assert.ok(issued.ok);
  const issuedFrag = paymentRequestFragment(issued.request);
  assert.equal(issuedFrag, `#v=3&network=testnet&code=USDC&issuer=${issuer}&to=${destination}&amount=25.5&expires=${expiresSec}`);
  assert.deepEqual(parsePaymentRequestFragment(issuedFrag), issued);
});

test("version 3 rejects missing, zero, negative, non-integer, out-of-range expiry or mixed fields", () => {
  const baseV3 = `#v=3&network=testnet&asset=XLM&to=${destination}&amount=1&expires=1893456000`;
  for (const invalid of [
    baseV3.replace("&expires=1893456000", ""),
    baseV3.replace("1893456000", "0"),
    baseV3.replace("1893456000", "-5"),
    baseV3.replace("1893456000", "1.5"),
    baseV3.replace("1893456000", "01893456000"),
    baseV3.replace("1893456000", "9999999999999"),
    baseV3 + `&code=USDC&issuer=${issuer}`,
    baseV3 + "&extra=1",
    `#v=3&network=testnet&code=USDC&issuer=${issuer}&to=${destination}&amount=1`,
    valid + "&expires=1893456000",
    v2 + "&expires=1893456000",
  ]) {
    assert.equal(parsePaymentRequestFragment(invalid).ok, false, invalid);
  }
  assert.equal(createTestnetPaymentRequest(destination, "1", "XLM", { expiresAt: "not-a-date" }).ok, false);
  assert.equal(createTestnetPaymentRequest(destination, "1", "XLM", { expiresAt: "1970-01-01T00:00:00.000Z" }).ok, false);
});

test("far-future expiry dates stay open and bound timer slices to avoid 32-bit overflow", () => {
  const farFuture = "2500-01-01T00:00:00.000Z";
  const created = createTestnetPaymentRequest(destination, "2", "XLM", { expiresAt: farFuture });
  assert.ok(created.ok);
  const parsed = parsePaymentRequestFragment(paymentRequestFragment(created.request));
  assert.ok(parsed.ok);
  assert.equal(parsed.request.expiresAt, farFuture);

  const nowMs = Date.parse("2026-12-21T12:00:00.000Z");
  assert.equal(isRequestExpired(parsed.request, nowMs), false);
  const info = formatRequestTimeLeft(farFuture, nowMs);
  assert.equal(info.expired, false);
  assert.match(info.label, /years left/);
  assert.ok(info.nextTickMs !== null && info.nextTickMs <= 60_000);

  const expiredInfo = formatRequestTimeLeft("2026-12-21T11:59:59.000Z", nowMs);
  assert.equal(expiredInfo.expired, true);
  assert.equal(expiredInfo.nextTickMs, null);
});
