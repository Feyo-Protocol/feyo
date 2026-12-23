import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyKeypadInput,
  assignIncomingPaymentsToSales,
  buildDailySummaryCsv,
  cancelSale,
  COUNTER_SALES_STORAGE_KEY,
  COUNTER_SETUP_STORAGE_KEY,
  createCounterSale,
  createCounterSetup,
  localDayKey,
  markSaleUnverified,
  prepareSaleVerification,
  readCounterSales,
  readCounterSetup,
  rejectSaleMatch,
  saleRequestFragment,
  summarizeDailySales,
  updateSaleCheckpoint,
  verifySaleWithEvidence,
  writeCounterSales,
  writeCounterSetup,
  type CounterSale,
} from "../src/lib/payments/sales-counter";
import { parsePaymentRequestFragment } from "../src/lib/payments/request";
import type { IncomingPayment } from "../src/lib/stellar/incoming-payments";
import {
  createTestnetHorizonVerificationClient,
  verifyTestnetPayment,
  type VerifiedTestnetPaymentEvidence,
} from "../src/lib/stellar/payment-verification";

const SELLER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const BUYER_A = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const BUYER_B = "GDMTVHLWJTHSUDMZVVMXXH6VJHA2ZV3HNG5LYNAZ6RTWB7GISM6PGTUV";
const ISSUER_A = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ISSUER_B = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

function makePayment(overrides: Partial<IncomingPayment> = {}): IncomingPayment {
  return {
    operationId: "1001",
    pagingToken: "1001",
    transactionHash: "a".repeat(64),
    from: BUYER_A,
    to: SELLER,
    amount: "10.0000000",
    asset: { type: "native", code: "XLM" },
    createdAt: "2026-12-23T10:05:00.000Z",
    ...overrides,
  };
}

async function verifyFixture(sale: CounterSale): Promise<VerifiedTestnetPaymentEvidence> {
  const prepared = prepareSaleVerification(sale);
  assert.equal(prepared.ok, true);
  if (!prepared.ok) throw new Error("Expected valid verification input");
  const expected = prepared.expected;
  const fetchImpl = (async (url: string) => {
    const path = new URL(url).pathname;
    if (path === `/transactions/${expected.transactionHash}`) {
      return Response.json({
        hash: expected.transactionHash,
        ledger: 4242,
        successful: true,
        created_at: "2026-12-23T10:05:05.000Z",
        source_account: expected.source,
        operation_count: 1,
      });
    }
    if (path === `/transactions/${expected.transactionHash}/operations`) {
      const assetFields = expected.asset.type === "native"
        ? { asset_type: "native" }
        : {
            asset_type: expected.asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
            asset_code: expected.asset.code,
            asset_issuer: expected.asset.issuer,
          };
      return Response.json({
        _embedded: {
          records: [
            {
              id: sale.matchedPayment!.operationId,
              transaction_hash: expected.transactionHash,
              transaction_successful: true,
              type: "payment",
              source_account: expected.source,
              from: expected.source,
              to: expected.destination,
              amount: sale.amount,
              ...assetFields,
            },
          ],
        },
      });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;

  const client = createTestnetHorizonVerificationClient({ fetchImpl });
  const result = await verifyTestnetPayment(expected, {
    client,
    now: () => new Date("2026-12-23T10:05:10.000Z"),
  });
  assert.equal(result.status, "verified");
  if (result.status !== "verified") throw new Error("Expected verified evidence");
  return result.evidence;
}

test("keypad input enforces exact Stellar decimal rules and supports backspace/clear", () => {
  let value = "";
  for (const key of ["0", "0", "1", "2", ".", ".", "5", "0", "0", "0", "0", "0", "1", "9"]) {
    value = applyKeypadInput(value, key);
  }
  assert.equal(value, "12.5000001");
  assert.equal(applyKeypadInput(value, "backspace"), "12.500000");
  assert.equal(applyKeypadInput(value, "clear"), "");
  assert.equal(applyKeypadInput("", "."), "0.");
});

test("setup persists recipient and asset once and recovers cleanly from damaged storage", () => {
  const storage = new MemoryStorage();
  const bad = createCounterSetup("not-an-address", "XLM");
  assert.equal(bad.ok, false);

  const ok = createCounterSetup(SELLER, { code: "USDC", issuer: ISSUER_A });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(writeCounterSetup(storage, ok.setup), true);
  const loaded = readCounterSetup(storage);
  assert.equal(loaded.damaged, false);
  assert.deepEqual(loaded.setup, ok.setup);

  storage.setItem(COUNTER_SETUP_STORAGE_KEY, "{broken");
  const damaged = readCounterSetup(storage);
  assert.equal(damaged.damaged, true);
  assert.equal(damaged.setup, null);
});

test("two equal sales and one payment complete only one sale", async () => {
  const setupRes = createCounterSetup(SELLER, "XLM");
  assert.equal(setupRes.ok, true);
  if (!setupRes.ok) return;

  const sale1Res = createCounterSale(setupRes.setup, "10", {
    id: "sale-equal-1",
    now: new Date("2026-12-23T10:00:00.000Z"),
  });
  const sale2Res = createCounterSale(setupRes.setup, "10", {
    id: "sale-equal-2",
    now: new Date("2026-12-23T10:01:00.000Z"),
  });
  assert.equal(sale1Res.ok, true);
  assert.equal(sale2Res.ok, true);
  if (!sale1Res.ok || !sale2Res.ok) return;

  const onePayment = makePayment({ operationId: "5001", amount: "10.0000000" });

  // First assignment: ONLY the first waiting sale receives the possible match; never verified automatically.
  const firstPass = assignIncomingPaymentsToSales([sale2Res.sale, sale1Res.sale], [onePayment]);
  assert.deepEqual(firstPass.matchedSaleIds, ["sale-equal-1"]);
  const firstSale1 = firstPass.sales.find((s) => s.id === "sale-equal-1")!;
  const firstSale2 = firstPass.sales.find((s) => s.id === "sale-equal-2")!;
  assert.equal(firstSale1.state, "possible_match");
  assert.equal(firstSale1.matchedPayment?.operationId, "5001");
  assert.equal(firstSale2.state, "waiting");
  assert.equal(firstSale2.matchedPayment, undefined);

  // Re-running with the same payment STILL leaves sale 2 waiting.
  const repeatedPass = assignIncomingPaymentsToSales(firstPass.sales, [onePayment]);
  assert.deepEqual(repeatedPass.matchedSaleIds, []);
  assert.equal(repeatedPass.sales.find((s) => s.id === "sale-equal-2")?.state, "waiting");

  // Verify sale 1 with live Horizon fixture evidence.
  const evidence = await verifyFixture(firstSale1);
  const verified = verifySaleWithEvidence(firstPass.sales, "sale-equal-1", evidence);
  assert.equal(verified.ok, true);
  if (!verified.ok) return;
  assert.equal(verified.sales.find((s) => s.id === "sale-equal-1")?.state, "verified");
  assert.equal(verified.sales.find((s) => s.id === "sale-equal-2")?.state, "waiting");

  // Even after sale 1 is verified, the same payment operation can NEVER match sale 2.
  const afterVerifyPass = assignIncomingPaymentsToSales(verified.sales, [onePayment]);
  assert.deepEqual(afterVerifyPass.matchedSaleIds, []);
  assert.equal(afterVerifyPass.sales.find((s) => s.id === "sale-equal-2")?.state, "waiting");

  // A second distinct payment DOES match sale 2.
  const secondPayment = makePayment({
    operationId: "5002",
    pagingToken: "5002",
    transactionHash: "b".repeat(64),
    from: BUYER_B,
    amount: "10.0000000",
  });
  const secondPass = assignIncomingPaymentsToSales(verified.sales, [onePayment, secondPayment]);
  assert.deepEqual(secondPass.matchedSaleIds, ["sale-equal-2"]);
  assert.equal(secondPass.sales.find((s) => s.id === "sale-equal-2")?.state, "possible_match");
  assert.equal(secondPass.sales.find((s) => s.id === "sale-equal-2")?.matchedPayment?.operationId, "5002");
});

test("rejecting a possible match frees the payment for another waiting sale and blocks re-matching the rejected sale", () => {
  const setupRes = createCounterSetup(SELLER, "XLM");
  assert.equal(setupRes.ok, true);
  if (!setupRes.ok) return;

  const s1 = createCounterSale(setupRes.setup, "5", { id: "sale-rej-1", now: new Date("2026-12-23T09:00:00.000Z") });
  const s2 = createCounterSale(setupRes.setup, "5", { id: "sale-rej-2", now: new Date("2026-12-23T09:01:00.000Z") });
  assert.equal(s1.ok && s2.ok, true);
  if (!s1.ok || !s2.ok) return;

  const payment = makePayment({ operationId: "6001", amount: "5.0000000" });
  const matched = assignIncomingPaymentsToSales([s1.sale, s2.sale], [payment]);
  assert.equal(matched.sales[0].state, "possible_match");

  const rejected = rejectSaleMatch(matched.sales, "sale-rej-1");
  assert.equal(rejected[0].state, "waiting");
  assert.deepEqual(rejected[0].rejectedOperationIds, ["6001"]);

  // Re-assigning the same payment skips sale-rej-1 and assigns to sale-rej-2.
  const reassigned = assignIncomingPaymentsToSales(rejected, [payment]);
  assert.deepEqual(reassigned.matchedSaleIds, ["sale-rej-2"]);
  assert.equal(reassigned.sales.find((s) => s.id === "sale-rej-1")?.state, "waiting");
  assert.equal(reassigned.sales.find((s) => s.id === "sale-rej-2")?.state, "possible_match");
});

test("issued asset issuer identity is enforced and spoofed verification evidence is rejected", async () => {
  const setupRes = createCounterSetup(SELLER, { code: "USDC", issuer: ISSUER_A });
  assert.equal(setupRes.ok, true);
  if (!setupRes.ok) return;

  const saleRes = createCounterSale(setupRes.setup, "7.25", {
    id: "sale-usdc-1",
    now: new Date("2026-12-23T11:00:00.000Z"),
  });
  assert.equal(saleRes.ok, true);
  if (!saleRes.ok) return;

  const wrongIssuerPayment = makePayment({
    operationId: "7001",
    amount: "7.2500000",
    asset: { type: "issued", code: "USDC", issuer: ISSUER_B },
  });
  const wrongPass = assignIncomingPaymentsToSales([saleRes.sale], [wrongIssuerPayment]);
  assert.deepEqual(wrongPass.matchedSaleIds, []);

  const rightPayment = makePayment({
    operationId: "7002",
    amount: "7.2500000",
    asset: { type: "issued", code: "USDC", issuer: ISSUER_A },
  });
  const rightPass = assignIncomingPaymentsToSales([saleRes.sale], [rightPayment]);
  assert.deepEqual(rightPass.matchedSaleIds, ["sale-usdc-1"]);

  // Spoofed/copied evidence object must NEVER verify a sale.
  const realEvidence = await verifyFixture(rightPass.sales[0]);
  const clonedEvidence = { ...realEvidence };
  const spoofed = verifySaleWithEvidence(rightPass.sales, "sale-usdc-1", clonedEvidence);
  assert.equal(spoofed.ok, false);
  assert.match(spoofed.message, /live Testnet Horizon check/i);

  // Genuine evidence succeeds.
  const genuine = verifySaleWithEvidence(rightPass.sales, "sale-usdc-1", realEvidence);
  assert.equal(genuine.ok, true);
});

test("reloading mid-sale preserves active sale, state, checkpoint and canonical request fragment", () => {
  const storage = new MemoryStorage();
  const setupRes = createCounterSetup(SELLER, "XLM");
  assert.equal(setupRes.ok, true);
  if (!setupRes.ok) return;

  const saleRes = createCounterSale(setupRes.setup, "14.5", {
    id: "sale-reload-1",
    now: new Date("2026-12-23T12:00:00.000Z"),
  });
  assert.equal(saleRes.ok, true);
  if (!saleRes.ok) return;

  const withCheckpoint = updateSaleCheckpoint([saleRes.sale], "sale-reload-1", "9999");
  assert.equal(writeCounterSales(storage, withCheckpoint, "sale-reload-1"), true);

  const restored = readCounterSales(storage);
  assert.equal(restored.damaged, false);
  assert.equal(restored.activeSaleId, "sale-reload-1");
  assert.equal(restored.sales.length, 1);
  assert.equal(restored.sales[0].amount, "14.5");
  assert.equal(restored.sales[0].watchCheckpoint, "9999");

  const parsedFragment = parsePaymentRequestFragment(saleRequestFragment(restored.sales[0]));
  assert.equal(parsedFragment.ok, true);
  if (parsedFragment.ok) {
    assert.equal(parsedFragment.request.amount, "14.5");
    assert.equal(parsedFragment.request.destination, SELLER);
  }

  // Corrupt storage fails closed without throwing.
  storage.setItem(COUNTER_SALES_STORAGE_KEY, "not-json");
  const corrupt = readCounterSales(storage);
  assert.equal(corrupt.damaged, true);
  assert.equal(corrupt.sales.length, 0);
  assert.equal(corrupt.activeSaleId, null);
});

test("daily summary keeps verified, unverified and cancelled sales strictly apart and exports safe CSV", async () => {
  const setupRes = createCounterSetup(SELLER, "XLM");
  assert.equal(setupRes.ok, true);
  if (!setupRes.ok) return;

  const dayDate = new Date("2026-12-23T12:00:00.000Z");
  const day = localDayKey(dayDate);
  const yesterday = new Date(dayDate.getTime() - 24 * 60 * 60 * 1000);

  const sVerified = createCounterSale(setupRes.setup, "12.5000001", { id: "sale-sum-1", now: dayDate });
  const sUnverified = createCounterSale(setupRes.setup, "3.25", { id: "sale-sum-2", now: dayDate });
  const sCancelled = createCounterSale(setupRes.setup, "99", { id: "sale-sum-3", now: dayDate });
  const sYesterday = createCounterSale(setupRes.setup, "777", { id: "sale-sum-old", now: yesterday });
  assert.equal(sVerified.ok && sUnverified.ok && sCancelled.ok && sYesterday.ok, true);
  if (!sVerified.ok || !sUnverified.ok || !sCancelled.ok || !sYesterday.ok) return;

  let sales: CounterSale[] = [sVerified.sale, sUnverified.sale, sCancelled.sale, sYesterday.sale];

  // Match and verify sVerified.
  const matched = assignIncomingPaymentsToSales(sales, [
    makePayment({ operationId: "8001", amount: "12.5000001", transactionHash: "c".repeat(64) }),
  ]);
  sales = matched.sales;
  const evidence = await verifyFixture(sales.find((s) => s.id === "sale-sum-1")!);
  const verified = verifySaleWithEvidence(sales, "sale-sum-1", evidence);
  assert.equal(verified.ok, true);
  if (!verified.ok) return;
  sales = verified.sales;

  // Finish sUnverified without verification, cancel sCancelled.
  sales = markSaleUnverified(sales, "sale-sum-2", dayDate);
  sales = cancelSale(sales, "sale-sum-3", dayDate);

  const summary = summarizeDailySales(sales, day);
  assert.equal(summary.totalSalesCount, 3);
  assert.equal(summary.verified.count, 1);
  assert.equal(summary.verified.totalsByAsset[0].formattedTotal, "12.5000001");
  assert.equal(summary.unverified.count, 1);
  assert.equal(summary.unverified.totalsByAsset[0].formattedTotal, "3.25");
  assert.equal(summary.cancelled.count, 1);
  assert.equal(summary.cancelled.totalsByAsset[0].formattedTotal, "99");

  const csv = buildDailySummaryCsv(sales, day);
  assert.match(csv, /"SUMMARY_VERIFIED","SUMMARY_VERIFIED","12\.5000001","XLM"/);
  assert.match(csv, /"SUMMARY_UNVERIFIED","SUMMARY_UNVERIFIED","3\.25","XLM"/);
  assert.match(csv, /"SUMMARY_CANCELLED","SUMMARY_CANCELLED","99","XLM"/);
  assert.ok(!csv.includes("777"), "Yesterday's sale must not appear in today's CSV");
});
