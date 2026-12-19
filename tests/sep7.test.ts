import assert from "node:assert/strict";
import test from "node:test";
import { createSep7Link, parseSep7Link } from "../src/lib/payments/sep7";
import { createTestnetPaymentRequest } from "../src/lib/payments/request";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";

const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const base = `web+stellar:pay?destination=${destination}&amount=1.8700001`;

test("round trips the exact Testnet request without submitting", () => {
  const original = createTestnetPaymentRequest(destination, "1.8700001");
  assert.ok(original.ok);
  const parsed = parseSep7Link(createSep7Link(original.request));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.request, original.request);
});

test("refuses missing network, Mainnet, ambiguous encoding and unsupported fields", () => {
  const validNetwork = base + "&network_passphrase=" + encodeURIComponent(STELLAR_TESTNET_PASSPHRASE);
  const cases: [string, RegExp][] = [
    [base, /Missing Testnet/],
    [base + "&network_passphrase=Public%20Global%20Stellar%20Network%20%3B%20September%202015", /must identify Stellar Testnet/],
    [validNetwork + "&amount=2", /Duplicate.*amount/],
    [validNetwork + "&msg=%FF", /percent encoding/],
    [validNetwork + "&msg=" + "x".repeat(301), /300 characters/],
    ...["callback", "memo", "memo_type", "asset_code", "asset_issuer", "signature", "origin_domain"].map(
      (field): [string, RegExp] => [validNetwork + "&" + field + "=x", new RegExp("Unsupported.*" + field)],
    ),
    [validNetwork.replace(":pay?", ":tx?"), /tx links/],
  ];
  for (const [input, expected] of cases) {
    const result = parseSep7Link(input);
    assert.ok(!result.ok);
    assert.match(result.message, expected);
  }
});

// Public examples from stellar-protocol/ecosystem/sep-0007.md.
test("rejects official SEP-7 examples without an explicit Testnet passphrase", () => {
  for (const link of [
    "web+stellar:pay?destination=GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO&amount=120.1234567&memo=skdjfasf&memo_type=MEMO_TEXT&msg=pay%20me%20with%20lumens",
    "web+stellar:pay?destination=GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO&amount=120.123&asset_code=USD&asset_issuer=GCRCUE2C5TBNIPYHMEP7NK5RWTT2WBSZ75CMARH7GDOHDDCQH3XANFOB&memo=hasysda987fs&memo_type=MEMO_TEXT&callback=url%3Ahttps%3A%2F%2FsomeSigningService.com%2Fhasysda987fs%3Fasset%3DUSD",
    "web+stellar:pay?destination=GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO&amount=120.1234567&memo=skdjfasf&memo_type=MEMO_TEXT&msg=pay%20me%20with%20lumens&origin_domain=someDomain.com",
    "web+stellar:pay?destination=GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO&amount=120.1234567&memo=skdjfasf&memo_type=MEMO_TEXT&msg=pay%20me%20with%20lumens&origin_domain=someDomain.com&signature=tbsLtlK%2FfouvRWk2UWFP47yHYeI1g1NEC%2FfEQvuXG6V8P%2BbeLxplYbOVtTk1g94Wp97cHZ3pVJy%2FtZNYobl3Cw%3D%3D"
  ]) {
    const result = parseSep7Link(link);
    assert.ok(!result.ok);
    assert.match(result.message, /Missing Testnet network passphrase/);
  }
});
