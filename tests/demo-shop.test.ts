import assert from "node:assert/strict";
import { test } from "node:test";
import { createShop } from "../examples/demo-shop/orders";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import { verifyTestnetPayment, type TestnetHorizonVerificationClient } from "../src/lib/stellar/payment-verification";

// A mocked ledger: one payment, so each case differs only in what the shop expects.
const SHOP = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const BUYER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ISSUER = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const HASH = "ab".repeat(32);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function ledger(payment: Record<string, unknown> | null): TestnetHorizonVerificationClient {
  return {
    horizonUrl: STELLAR_TESTNET_HORIZON_URL,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    getTransaction: async () => (payment ? json({ hash: HASH, ledger: 99, successful: true, created_at: "2026-12-18T10:00:00Z", source_account: BUYER, operation_count: 1 }) : json({}, 404)),
    getOperations: async () => json({ _embedded: { records: payment ? [{ id: "42", transaction_hash: HASH, transaction_successful: true, source_account: BUYER, type: "payment", from: BUYER, to: SHOP, asset_type: "native", ...payment }] : [] } }),
  };
}
const shopWith = (payment: Record<string, unknown> | null, now = () => 0) =>
  createShop({ destination: SHOP, now, verify: (expected) => verifyTestnetPayment(expected, { client: ledger(payment), now: () => new Date("2026-12-18T10:01:00Z") }) });

test("the full flow: the server checks the ledger and only then marks the order paid", async () => {
  const probe = shopWith(null);
  const amount = probe.createOrder("mug")!.amount;
  assert.equal(amount, "10.0000001");
  const shop = shopWith({ amount });
  const order = shop.createOrder("mug")!;
  assert.equal(order.state, "waiting");
  const result = await shop.submitPayment(order.id, HASH, BUYER);
  assert.ok(result.ok);
  assert.equal(result.order.state, "paid");
  assert.equal(shop.getOrder(order.id)?.paidHash, HASH);
});

test("one transaction cannot pay for two orders", async () => {
  const shop = shopWith({ amount: "10.0000001" });
  const first = shop.createOrder("mug")!;
  const second = shop.createOrder("mug")!;
  assert.equal((await shop.submitPayment(first.id, HASH, BUYER)).ok, true);
  const again = await shop.submitPayment(second.id, HASH, BUYER);
  assert.ok(!again.ok);
  assert.equal(again.reason, "hash_already_used");
  assert.equal(shop.getOrder(second.id)?.state, "waiting");
});

test("a wrong amount, a wrong asset and a missing transaction never pay an order", async () => {
  const wrongAmount = shopWith({ amount: "10.0000002" });
  const a = wrongAmount.createOrder("mug")!;
  assert.equal((await wrongAmount.submitPayment(a.id, HASH, BUYER)).ok && wrongAmount.getOrder(a.id)?.state, "problem");

  const wrongAsset = shopWith({ amount: "10.0000001", asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER });
  const b = wrongAsset.createOrder("mug")!;
  await wrongAsset.submitPayment(b.id, HASH, BUYER);
  assert.equal(wrongAsset.getOrder(b.id)?.state, "problem");

  const missing = shopWith(null);
  const c = missing.createOrder("mug")!;
  await missing.submitPayment(c.id, HASH, BUYER);
  assert.equal(missing.getOrder(c.id)?.state, "waiting");
  assert.notEqual(missing.getOrder(c.id)?.state, "paid");
});

test("bad hashes, unknown orders and expired orders are refused", async () => {
  let clock = 0;
  const shop = shopWith({ amount: "10.0000001" }, () => clock);
  const order = shop.createOrder("mug")!;
  const bad = await shop.submitPayment(order.id, "not-a-hash", BUYER);
  assert.ok(!bad.ok && bad.reason === "invalid_hash");
  const unknown = await shop.submitPayment("order-99", HASH, BUYER);
  assert.ok(!unknown.ok && unknown.reason === "unknown_order");
  clock = 16 * 60_000;
  const late = await shop.submitPayment(order.id, HASH, BUYER);
  assert.ok(!late.ok && late.reason === "not_waiting");
  assert.equal(shop.getOrder(order.id)?.state, "expired");
  assert.equal(shop.createOrder("nope"), null);
});
