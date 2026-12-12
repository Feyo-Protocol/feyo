import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestnetPaymentRequest, parsePaymentRequestFragment, paymentRequestFragment } from "../src/lib/payments/request";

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
