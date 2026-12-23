import assert from "node:assert/strict";
import test from "node:test";
import {
  appendOpenOffersPage,
  fetchAccountOpenOffers,
  fetchOrderBookAgainstXlm,
  formatFractionPrice,
  multiplyStroopsByFraction,
  parseOpenOffersPage,
  parseOrderBookAgainstXlm,
} from "../src/lib/stellar/asset-market";

const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const OTHER_ISSUER = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const ACCOUNT = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";

test("exact fraction math uses price_r instead of rounded decimal", () => {
  const fraction = { n: BigInt(1), d: BigInt(3) };
  const formatted = formatFractionPrice(fraction);
  assert.equal(formatted.label, "1/3");
  assert.equal(formatted.decimal, "0.3333333");
  assert.equal(formatted.exact, false);

  // 30.0000000 * (1/3) = 10.0000000 exact, whereas 30 * 0.3333333 = 9.9999990.
  const exact = multiplyStroopsByFraction(BigInt("300000000"), BigInt(1), BigInt(3));
  assert.equal(exact.formatted, "10");
  assert.equal(exact.exact, true);

  // Tiny price below 7 decimals still formats cleanly.
  const tiny = formatFractionPrice({ n: BigInt(1), d: BigInt(100_000_000) });
  assert.equal(tiny.decimal, "0.00000001");
  assert.equal(tiny.exact, true);
});

test("parses normal order book with exact fraction math and clear buy/sell sides", () => {
  const payload = {
    base: { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER },
    counter: { asset_type: "native" },
    bids: [
      { price_r: { n: 2, d: 1 }, price: "2.0000000", amount: "10.0000000" },
      { price_r: { n: 5, d: 2 }, price: "2.5000000", amount: "25.0000000" },
    ],
    asks: [
      { price_r: { n: 10, d: 3 }, price: "3.3333333", amount: "3.0000000" },
      { price_r: { n: 3, d: 1 }, price: "3.0000000", amount: "2.0000000" },
    ],
  };

  const result = parseOrderBookAgainstXlm(payload, { code: "USDC", issuer: ISSUER });
  assert.ok(result.ok);
  assert.equal(result.value.reversedPair, false);
  // Best buy offer (highest price) first.
  assert.equal(result.value.buyOffers.length, 2);
  assert.equal(result.value.buyOffers[0].pricePerAssetXlm, "2.5");
  assert.equal(result.value.buyOffers[0].xlmAmount, "25");
  assert.equal(result.value.buyOffers[0].assetAmount, "10");
  assert.equal(result.value.buyOffers[1].pricePerAssetXlm, "2");
  assert.equal(result.value.buyOffers[1].assetAmount, "5");
  // Sell offer: 3 USDC at 10/3 XLM/USDC = exactly 10 XLM (not 9.9999999).
  assert.equal(result.value.sellOffers.length, 2);
  assert.equal(result.value.sellOffers[0].pricePerAssetXlm, "3");
  assert.equal(result.value.sellOffers[0].assetAmount, "2");
  assert.equal(result.value.sellOffers[0].xlmAmount, "6");
  assert.equal(result.value.sellOffers[1].pricePerAssetXlm, "3.3333333");
  assert.equal(result.value.sellOffers[1].assetAmount, "3");
  assert.equal(result.value.sellOffers[1].xlmAmount, "10");
  assert.equal(result.value.sellOffers[1].xlmAmountExact, true);
});

test("reversed pair swaps Horizon bids/asks and inverts price_r accurately", () => {
  // base = XLM, counter = USDC
  const reversedPayload = {
    base: { asset_type: "native" },
    counter: { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER },
    // Horizon ask: someone selling 10 XLM at 1/2 USDC per XLM (= 2 XLM per USDC).
    // That person is BUYING USDC with XLM -> buyOffers.
    asks: [
      { price_r: { n: 1, d: 2 }, price: "0.5000000", amount: "10.0000000" },
    ],
    // Horizon bid: someone buying XLM with 15 USDC at 3/10 USDC per XLM (= 10/3 XLM per USDC).
    // That person is SELLING USDC for XLM -> sellOffers.
    bids: [
      { price_r: { n: 3, d: 10 }, price: "0.3000000", amount: "15.0000000" },
    ],
  };

  const result = parseOrderBookAgainstXlm(reversedPayload, { code: "USDC", issuer: ISSUER });
  assert.ok(result.ok);
  assert.equal(result.value.reversedPair, true);

  assert.equal(result.value.buyOffers.length, 1);
  assert.deepEqual(result.value.buyOffers[0].priceFraction, { n: BigInt(2), d: BigInt(1) });
  assert.equal(result.value.buyOffers[0].pricePerAssetXlm, "2");
  assert.equal(result.value.buyOffers[0].xlmAmount, "10");
  assert.equal(result.value.buyOffers[0].assetAmount, "5");

  assert.equal(result.value.sellOffers.length, 1);
  assert.deepEqual(result.value.sellOffers[0].priceFraction, { n: BigInt(10), d: BigInt(3) });
  assert.equal(result.value.sellOffers[0].assetAmount, "15");
  assert.equal(result.value.sellOffers[0].xlmAmount, "50");
  assert.equal(result.value.sellOffers[0].xlmAmountExact, true);
});

test("rejects order book with same asset code from a different issuer", () => {
  const wrongIssuer = {
    base: { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: OTHER_ISSUER },
    counter: { asset_type: "native" },
    bids: [],
    asks: [],
  };
  const result = parseOrderBookAgainstXlm(wrongIssuer, { code: "USDC", issuer: ISSUER });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error.message, /different asset or issuer/i);
  }
});

test("fetchOrderBookAgainstXlm builds Testnet query and handles empty book and 429", async () => {
  let seenUrl = "";
  const empty = await fetchOrderBookAgainstXlm("USDC", ISSUER, {
    fetchImpl: async (url) => {
      seenUrl = String(url);
      return Response.json({
        base: { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER },
        counter: { asset_type: "native" },
        bids: [],
        asks: [],
      });
    },
  });
  assert.ok(empty.ok);
  assert.equal(empty.value.buyOffers.length, 0);
  assert.equal(empty.value.sellOffers.length, 0);
  assert.match(seenUrl, /^https:\/\/horizon-testnet\.stellar\.org\/order_book\?/);
  assert.match(seenUrl, /selling_asset_code=USDC/);
  assert.match(seenUrl, new RegExp(`selling_asset_issuer=${ISSUER}`));
  assert.match(seenUrl, /buying_asset_type=native/);

  const limited = await fetchOrderBookAgainstXlm("USDC", ISSUER, {
    fetchImpl: async () => new Response(null, { status: 429 }),
  });
  assert.equal(limited.ok, false);
  if (!limited.ok) assert.equal(limited.error.code, "rate_limited");
});

test("open offers paginate without duplicates and reject wrong seller or malformed records", async () => {
  const page1 = parseOpenOffersPage(
    {
      _embedded: {
        records: [
          {
            id: "101",
            paging_token: "101",
            seller: ACCOUNT,
            selling: { asset_type: "native" },
            buying: { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER },
            amount: "30.0000000",
            price_r: { n: 1, d: 3 },
            price: "0.3333333",
            last_modified_time: "2026-12-20T10:00:00Z",
          },
          {
            id: "102",
            paging_token: "102",
            seller: OTHER_ISSUER, // wrong seller
            selling: { asset_type: "native" },
            buying: { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER },
            amount: "5.0000000",
            price_r: { n: 1, d: 1 },
          },
        ],
      },
    },
    ACCOUNT,
  );
  assert.ok(page1.ok);
  assert.equal(page1.value.offers.length, 1);
  assert.equal(page1.value.malformed, 1);
  assert.equal(page1.value.nextCursor, "102");
  assert.equal(page1.value.offers[0].lockedAmount, "30");
  assert.equal(page1.value.offers[0].expectedBuyingAmount, "10");
  assert.equal(page1.value.offers[0].expectedBuyingExact, true);

  const page2 = parseOpenOffersPage(
    {
      _embedded: {
        records: [
          {
            id: "101", // duplicate from page 1
            paging_token: "101",
            seller: ACCOUNT,
            selling: { asset_type: "native" },
            buying: { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER },
            amount: "30.0000000",
            price_r: { n: 1, d: 3 },
          },
          {
            id: "103",
            paging_token: "103",
            seller: ACCOUNT,
            selling: { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER },
            buying: { asset_type: "native" },
            amount: "12.5000000",
            price_r: { n: 2, d: 1 },
          },
          {
            id: "103",
            paging_token: "103",
            seller: ACCOUNT,
            selling: { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER },
            buying: { asset_type: "native" },
            amount: "12.5000000",
            price_r: { n: 2, d: 1 },
          },
        ],
      },
    },
    ACCOUNT,
    "102",
  );
  assert.ok(page2.ok);
  const combined = appendOpenOffersPage(appendOpenOffersPage(null, page1.value), page2.value);
  assert.deepEqual(combined.offers.map((o) => o.id), ["101", "103"]);
  assert.equal(combined.malformed, 1);

  const invalidAccount = await fetchAccountOpenOffers("not-a-key");
  assert.equal(invalidAccount.ok, false);
});
