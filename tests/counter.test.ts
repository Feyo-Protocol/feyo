import assert from "node:assert/strict";
import test from "node:test";
import {
  applyIncomingCounterPayments,
  cancelSale,
  createCounterSale,
  EMPTY_COUNTER_STATE,
  exportDailySalesCsv,
  loadCounterState,
  markSaleVerified,
  saveCounterState,
  summarizeDailySales,
  type CounterConfig,
  type CounterPaymentCandidate,
  type CounterState,
} from "../src/lib/payments/counter";

const RECIPIENT = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const PAYER = "GBDEVU63Y6NTHJQQZIKVTC23NWLQVP3WJ2RI2OTSJTNYOIGICST6DUXR";
const TX_HASH_1 = "a".repeat(64);

const CONFIG: CounterConfig = {
  recipient: RECIPIENT,
  asset: "XLM",
};

test("two equal sales and one payment complete only one sale (as possible_match)", () => {
  const now = new Date("2026-12-23T10:00:00.000Z");
  const s1 = createCounterSale(CONFIG, "10", { id: "sale-1", now });
  const s2 = createCounterSale(CONFIG, "10", { id: "sale-2", now });
  assert.equal(s1.ok, true);
  assert.equal(s2.ok, true);
  if (!s1.ok || !s2.ok) return;

  const state: CounterState = {
    config: CONFIG,
    activeSaleId: s1.sale.id,
    sales: [s1.sale, s2.sale],
  };

  const incoming: CounterPaymentCandidate = {
    operationId: "1001",
    transactionHash: TX_HASH_1,
    source: PAYER,
    destination: RECIPIENT,
    amountStroops: "100000000",
    asset: "XLM",
    createdAt: "2026-12-23T10:01:00.000Z",
  };

  const firstPass = applyIncomingCounterPayments(state, [incoming]);
  assert.deepEqual(firstPass.matchedSaleIds, ["sale-1"]);
  assert.equal(firstPass.state.sales[0].state, "possible_match");
  assert.equal(firstPass.state.sales[1].state, "waiting");

  // Re-delivering the exact same payment must never claim sale-2
  const secondPass = applyIncomingCounterPayments(firstPass.state, [incoming]);
  assert.deepEqual(secondPass.matchedSaleIds, []);
  assert.equal(secondPass.state.sales[1].state, "waiting");

  // Even after sale-1 is verified, the same payment still cannot claim sale-2
  const verifiedState = markSaleVerified(secondPass.state, "sale-1", {
    verifiedAt: "2026-12-23T10:02:00.000Z",
    ledger: 12345,
  });
  assert.equal(verifiedState.sales[0].state, "verified");

  const thirdPass = applyIncomingCounterPayments(verifiedState, [incoming]);
  assert.deepEqual(thirdPass.matchedSaleIds, []);
  assert.equal(thirdPass.state.sales[1].state, "waiting");
});

test("reloading in the middle of a sale preserves active sale and config", () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };

  const created = createCounterSale(CONFIG, "25.5", {
    id: "sale-reload",
    now: new Date("2026-12-23T11:00:00.000Z"),
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const state: CounterState = {
    config: CONFIG,
    activeSaleId: created.sale.id,
    sales: [created.sale],
  };

  saveCounterState(state, mockStorage);
  const restored = loadCounterState(mockStorage);

  assert.equal(restored.activeSaleId, "sale-reload");
  assert.equal(restored.config?.recipient, RECIPIENT);
  assert.equal(restored.sales.length, 1);
  assert.equal(restored.sales[0].amount, "25.5");
  assert.equal(restored.sales[0].state, "waiting");
});

test("daily summary keeps verified, unverified, and cancelled sales separate and exports CSV", () => {
  const now = new Date("2026-12-23T12:00:00.000Z");
  const s1 = createCounterSale(CONFIG, "10", { id: "s1", now });
  const s2 = createCounterSale(CONFIG, "15", { id: "s2", now });
  const s3 = createCounterSale(CONFIG, "5", { id: "s3", now });
  assert.equal(s1.ok && s2.ok && s3.ok, true);
  if (!s1.ok || !s2.ok || !s3.ok) return;

  let state: CounterState = {
    ...EMPTY_COUNTER_STATE,
    config: CONFIG,
    sales: [s1.sale, s2.sale, s3.sale],
  };

  state = applyIncomingCounterPayments(state, [
    {
      operationId: "2001",
      transactionHash: TX_HASH_1,
      source: PAYER,
      destination: RECIPIENT,
      amountStroops: "100000000",
      asset: "XLM",
      createdAt: now.toISOString(),
    },
  ]).state;

  state = markSaleVerified(state, "s1", { verifiedAt: now.toISOString(), ledger: 99 });
  state = cancelSale(state, "s3");

  const summary = summarizeDailySales(state.sales, now);
  assert.equal(summary.verified.count, 1);
  assert.equal(summary.verified.totalFormatted, "10");
  assert.equal(summary.unverified.count, 1);
  assert.equal(summary.unverified.totalFormatted, "15");
  assert.equal(summary.cancelled.count, 1);
  assert.equal(summary.cancelled.totalFormatted, "5");

  const csv = exportDailySalesCsv(state.sales, now);
  assert.match(csv, /^"time","amount","asset","state","transaction_hash"/);
  assert.match(csv, /"10","XLM","verified"/);
  assert.match(csv, /"15","XLM","waiting"/);
  assert.match(csv, /"5","XLM","cancelled"/);
});