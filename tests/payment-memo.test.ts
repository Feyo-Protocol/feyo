import assert from "node:assert/strict";
import { test } from "node:test";
import { createPaymentIntent, deserializePaymentIntent, serializePaymentIntent } from "../src/lib/payments/intent";
import { MAX_MEMO_ID, parsePaymentMemo } from "../src/lib/payments/memo";

function intent(memo: unknown) {
  return createPaymentIntent({
    intentId: "pi_memotest01",
    idempotencyKey: "memo-test-idempotency-01",
    createdAt: "2026-12-05T10:00:00.000Z",
    amount: "1",
    asset: { type: "native", code: "XLM" },
    destination: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
    network: "testnet",
    memo: memo as never,
  });
}

test("memo validation counts UTF-8 bytes and rejects a multi-byte 29-byte value", () => {
  const at28Bytes = "🙂".repeat(7);
  const at29Bytes = "a".repeat(25) + "🙂";
  assert.equal(new TextEncoder().encode(at28Bytes).length, 28);
  assert.equal(new TextEncoder().encode(at29Bytes).length, 29);
  assert.equal(intent({ type: "text", value: at28Bytes }).ok, true);
  const invalid = intent({ type: "text", value: at29Bytes });
  assert.equal(invalid.ok, false);
  assert.equal(!invalid.ok && invalid.issues[0].field, "memo");
});

test("memo IDs accept zero and uint64 max, and reject one above uint64 max", () => {
  assert.deepEqual(parsePaymentMemo({ type: "id", value: "0" }), { type: "id", value: "0" });
  assert.deepEqual(parsePaymentMemo({ type: "id", value: MAX_MEMO_ID.toString() }), { type: "id", value: MAX_MEMO_ID.toString() });
  assert.equal(parsePaymentMemo({ type: "id", value: (MAX_MEMO_ID + BigInt(1)).toString() }), null);
});

test("serialized memo intent round-trips the exact memo and rejects malformed shape", () => {
  const created = intent({ type: "text", value: "memo🙂" });
  assert.ok(created.ok);
  const parsed = deserializePaymentIntent(serializePaymentIntent(created.intent));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.intent.memo, { type: "text", value: "memo🙂" });
  assert.equal(deserializePaymentIntent(JSON.stringify({ ...JSON.parse(serializePaymentIntent(created.intent)), memo: { type: "text", value: "x".repeat(29) } })).ok, false);
});
