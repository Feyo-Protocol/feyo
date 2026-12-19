import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import receivingFixture from "./fixtures/qr/receiving-address.json";
import decodedFixtures from "./fixtures/qr/decoded.json";
import { encodeQr } from "../src/lib/payments/qr";
import { parseScannedFeyoLink } from "../src/lib/payments/scan";

const recipient = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const issuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const origin = "https://feyo-silk.vercel.app";
const native = origin + "/app/requests#v=1&network=testnet&asset=XLM&to=" + recipient + "&amount=1.2";
const issued = origin + "/app/requests#v=2&network=testnet&code=USD&issuer=" + issuer + "&to=" + recipient + "&amount=25.5";

test("the QR generator handles several byte lengths without leaking data over the network", () => {
  for (const text of ["hi", native, issued, "a".repeat(350), "a".repeat(600)]) {
    const grid = encodeQr(text);
    const side = grid.length;
    assert.equal((side - 17) % 4, 0);
    assert.ok(side >= 21 && side <= 97);
    assert.ok(grid.every((row) => row.length === side && row.every((bit) => typeof bit === "boolean")));
    assert.deepEqual(grid, encodeQr(text), "stable, deterministic module output");
    assert.match(createHash("sha256").update(grid.map((row) => row.map(Number).join("")).join("")).digest("hex"), /^[0-9a-f]{64}$/);
  }
  assert.throws(() => encodeQr(""), /QR input must be/);
  assert.throws(() => encodeQr("a".repeat(900)), /QR input must be/);
});

test("scanner accepts only same-origin strict Feyo request or receipt links", () => {
  assert.deepEqual(parseScannedFeyoLink(native, origin), { ok: true, href: native });
  assert.deepEqual(parseScannedFeyoLink(issued, origin), { ok: true, href: issued });
  assert.equal(parseScannedFeyoLink(issued.replace(origin, "https://evil.test"), origin).ok, false);
  assert.equal(parseScannedFeyoLink(origin + "/app/requests#v=3", origin).ok, false);
  assert.equal(parseScannedFeyoLink(issued + "&amount=9", origin).ok, false);
  assert.equal(parseScannedFeyoLink(origin + "/app/requests?next=https://evil.test" + native.slice(native.indexOf("#")), origin).ok, false);
  assert.equal(parseScannedFeyoLink(origin + "/app/requests#v=2&" + "x".repeat(1000), origin).ok, false);
  assert.equal(parseScannedFeyoLink(12, origin).ok, false);
  assert.equal(parseScannedFeyoLink("javascript:alert(1)", origin).ok, false);
});


test("QR output matches independently encoded and decoded known-answer fixtures for versions 1–20", () => {
  assert.deepEqual([...new Set(decodedFixtures.cases.map(value => value.version))].sort((a,b)=>a-b),Array.from({length:20},(_,i)=>i+1));
  for (const fixture of decodedFixtures.cases) {
    const grid=encodeQr(fixture.input);
    assert.equal(fixture.input,fixture.decoded);
    assert.equal(new TextEncoder().encode(fixture.input).length,fixture.bytes);
    assert.equal((grid.length-17)/4,fixture.version);
    const fingerprint=createHash("sha256").update(grid.map(row=>row.map(Number).join("")).join("\n")).digest("hex");
    assert.equal(fingerprint,fixture.matrixSha256,`independent QR v${fixture.version} fixture`);
  }
});

test("the plain receiving address matches an independently encoded and decoded QR", async () => {
  const recorded = receivingFixture;
  for (const fixture of recorded.cases) {
    assert.equal(fixture.input, issuer);
    assert.equal(fixture.decoded, issuer);
    const grid = encodeQr(issuer);
    const digest = createHash("sha256").update(grid.map(row => row.map(Number).join("")).join("\n")).digest("hex");
    assert.equal(digest, fixture.matrixSha256);
  }
});
