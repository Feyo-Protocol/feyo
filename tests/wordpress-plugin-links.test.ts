import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTestnetPaymentRequest, paymentRequestFragment } from "../src/lib/payments/request";

// The WordPress plugin builds links in PHP. These shared examples must match what Feyo creates.
const examples = JSON.parse(readFileSync(join(process.cwd(), "packages/wordpress-plugin/tests/examples.json"), "utf8")) as Array<{
  name: string;
  to: string;
  amount: string;
  asset: "XLM" | { code: string; issuer: string };
  fragment: string;
}>;

test("shared example links are identical to the ones Feyo creates", () => {
  assert.ok(examples.length >= 3);
  for (const example of examples) {
    const created = createTestnetPaymentRequest(example.to, example.amount, example.asset);
    assert.ok(created.ok, example.name);
    assert.equal(paymentRequestFragment(created.request), example.fragment, example.name);
  }
});
