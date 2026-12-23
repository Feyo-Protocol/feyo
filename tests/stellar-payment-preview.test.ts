import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { createPaymentIntent, type PaymentAsset, type PaymentIntent } from "../src/lib/payments/intent";
import type { PaymentMemo } from "../src/lib/payments/memo";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import {
  buildUnsignedTestnetPaymentPreview,
  confirmUnsignedPaymentReview,
  decodeUnsignedTestnetPaymentXdr,
  isReviewedUnsignedTestnetPayment,
  isUnsignedPaymentPreviewExpired,
  MAX_PREVIEW_FEE_STROOPS,
} from "../src/lib/stellar/payment-preview";

const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const ISSUER = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const NOW = new Date("2026-11-30T10:00:00.000Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

function intent(overrides: { amount?: string; asset?: PaymentAsset; destination?: string; network?: "testnet" | "public"; memo?: PaymentMemo } = {}): PaymentIntent {
  const result = createPaymentIntent({
    intentId: "pi_previewtest01",
    idempotencyKey: "preview-idempotency-key-01",
    createdAt: "2026-11-30T09:59:00.000Z",
    amount: overrides.amount ?? "1.8700001",
    asset: overrides.asset ?? { type: "native", code: "XLM" },
    destination: overrides.destination ?? DESTINATION,
    network: overrides.network ?? "testnet",
    ...(overrides.memo === undefined ? {} : { memo: overrides.memo }),
  });
  assert.ok(result.ok, JSON.stringify(!result.ok && result.issues));
  return result.intent;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Latest-Ledger": "654321" },
  });
}

interface HorizonFixture {
  source?: () => Response;
  destination?: () => Response;
  fees?: () => Response;
  ledger?: () => Response;
}

const sourceAccount = (overrides: Record<string, unknown> = {}) => ({
  account_id: SOURCE,
  thresholds: { med_threshold: 1 }, signers: [{ key: SOURCE, type: "ed25519_public_key", weight: 1 }],
  sequence: "4294967296", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  balances: [{ asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000" }],
  ...overrides,
});
const feeStats = (p70 = "150", base = "100") => ({ last_ledger_base_fee: base, fee_charged: { p70 } });

function horizon(fixture: HorizonFixture = {}, requested: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${SOURCE}`) return (fixture.source ?? (() => json(sourceAccount())))();
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/accounts/${DESTINATION}`) {
      return (fixture.destination ?? (() => json({ account_id: DESTINATION, balances: [] })))();
    }
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/fee_stats`) return (fixture.fees ?? (() => json(feeStats())))();
    if (url === `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`) return (fixture.ledger ?? (() => json({ _embedded: { records: [{ sequence: 654321, base_reserve_in_stroops: 5_000_000 }] } })))();
    throw new Error(`Unexpected request ${url}`);
  }) as typeof fetch;
}

const options = (fetchImpl: typeof fetch) => ({ fetchImpl, now: () => NOW });

test("payment preview: builds unsigned Testnet XDR that decodes to the exact intent", async () => {
  const requested: string[] = [];
  const result = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon({}, requested)));
  assert.ok(result.ok, JSON.stringify(!result.ok && result.error));
  const { preview } = result;

  assert.equal(preview.signed, false);
  assert.equal(preview.submitted, false);
  assert.equal(preview.latestLedger, 654321);
  assert.deepEqual(requested.sort(), [
    `${STELLAR_TESTNET_HORIZON_URL}/accounts/${SOURCE}`,
    `${STELLAR_TESTNET_HORIZON_URL}/accounts/${DESTINATION}`,
    `${STELLAR_TESTNET_HORIZON_URL}/fee_stats`,
    `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`,
  ]);

  // Decode independently with the SDK, not through Feyo's decoder.
  const tx = TransactionBuilder.fromXDR(preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok("source" in tx && "sequence" in tx);
  assert.equal(tx.networkPassphrase, STELLAR_TESTNET_PASSPHRASE);
  assert.equal(tx.source, SOURCE);
  assert.equal(tx.sequence, "4294967297");
  assert.equal(tx.fee, "150");
  assert.equal(tx.signatures.length, 0);
  assert.deepEqual(tx.timeBounds, { minTime: String(NOW_SECONDS), maxTime: String(NOW_SECONDS + 300) });
  assert.equal(tx.operations.length, 1);
  const op = tx.operations[0];
  assert.equal(op.type, "payment");
  if (op.type !== "payment") return;
  assert.equal(op.destination, DESTINATION);
  assert.ok(op.asset.isNative());
  assert.equal(op.amount, "1.8700001");

  assert.equal(preview.amountStroops, "18700001");
  assert.equal(preview.amount, "1.8700001");
  assert.equal(preview.sourceAccountSequence, "4294967296");
});

test("payment preview: exact decimals round-trip in stroops without floating point", async () => {
  for (const [amount, stroops] of [
    ["0.0000001", "1"],
    ["0.1", "1000000"],
    ["0.3", "3000000"],
    ["12.5", "125000000"],
    ["9.9999999", "99999999"],
  ] as const) {
    const result = await buildUnsignedTestnetPaymentPreview(SOURCE, intent({ amount }), options(horizon()));
    assert.ok(result.ok, amount);
    assert.equal(result.preview.amountStroops, stroops);
    const decoded = decodeUnsignedTestnetPaymentXdr(result.preview.unsignedXdr);
    assert.ok(decoded.ok);
    assert.equal(decoded.value.amountStroops, stroops);
  }
});

test("payment preview: rejects a destination that requires a memo", async () => {
  const result = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon({
    destination: () => json({ account_id: DESTINATION, data: { "config.memo_required": "MQ==" } }),
  })));
  assert.equal(!result.ok && result.error.code, "memo_required");
});

test("payment preview: allows a required text memo and displays the value decoded from XDR", async () => {
  const memo = { type: "text" as const, value: "invoice-28-🙂" };
  const result = await buildUnsignedTestnetPaymentPreview(SOURCE, intent({ memo }), options(horizon({
    destination: () => json({ account_id: DESTINATION, data: { "config.memo_required": "MQ==" } }),
  })));
  assert.ok(result.ok, JSON.stringify(!result.ok && result.error));
  assert.deepEqual(result.preview.memo, memo);
  const decoded = decodeUnsignedTestnetPaymentXdr(result.preview.unsignedXdr);
  assert.ok(decoded.ok);
  if (decoded.ok) assert.deepEqual(decoded.value.memo, memo);
});

test("payment preview: keeps ID memo zero and uint64 max exact in XDR", async () => {
  for (const value of ["0", "18446744073709551615"]) {
    const result = await buildUnsignedTestnetPaymentPreview(SOURCE, intent({ memo: { type: "id", value } }), options(horizon()));
    assert.ok(result.ok, JSON.stringify(!result.ok && result.error));
    assert.deepEqual(result.preview.memo, { type: "id", value });
  }
});

test("payment preview: builds an exact issued-asset payment and rejects Mainnet", async () => {
  const requested: string[] = [];
  const issued = await buildUnsignedTestnetPaymentPreview(
    SOURCE,
    intent({ asset: { type: "issued", code: "USDC", issuer: ISSUER } }),
    options(horizon({
      source: () => json(sourceAccount({ balances: [
        { asset_type: "native", balance: "100", selling_liabilities: "0" },
        { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "10", limit: "100", is_authorized: true },
      ] })),
      destination: () => json({ account_id: DESTINATION, balances: [
        { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "0", limit: "100", is_authorized: true },
      ] }),
    }, requested))
  );
  assert.ok(issued.ok, JSON.stringify(!issued.ok && issued.error));
  assert.deepEqual(issued.preview.asset, { type: "issued", code: "USDC", issuer: ISSUER });
  const decoded = decodeUnsignedTestnetPaymentXdr(issued.preview.unsignedXdr);
  assert.ok(decoded.ok);
  assert.deepEqual(decoded.value.asset, issued.preview.asset);

  const before = requested.length;
  const mainnet = await buildUnsignedTestnetPaymentPreview(SOURCE, intent({ network: "public" }), options(horizon({}, requested)));
  assert.equal(!mainnet.ok && mainnet.error.code, "unsupported_network");
  assert.equal(requested.length, before);
});

test("payment preview: rejects invalid, secret-key and same-account sources without contacting Horizon", async () => {
  const requested: string[] = [];
  for (const source of ["", "not-a-key", Keypair.random().secret()]) {
    const result = await buildUnsignedTestnetPaymentPreview(source, intent(), options(horizon({}, requested)));
    assert.equal(!result.ok && result.error.code, "invalid_source");
  }
  const same = await buildUnsignedTestnetPaymentPreview(DESTINATION, intent(), options(horizon({}, requested)));
  assert.equal(!same.ok && same.error.code, "same_source_and_destination");
  assert.equal(requested.length, 0);
});

test("payment preview: rejects non-draft or tampered intents", async () => {
  const requested: string[] = [];
  const awaiting = { ...intent(), status: "awaiting_authorization" as const };
  const nonDraft = await buildUnsignedTestnetPaymentPreview(SOURCE, awaiting, options(horizon({}, requested)));
  assert.equal(!nonDraft.ok && nonDraft.error.code, "invalid_request");

  const base = intent();
  const tampered = { ...base, amount: { ...base.amount, minorUnits: BigInt(1) } };
  const mismatch = await buildUnsignedTestnetPaymentPreview(SOURCE, tampered, options(horizon({}, requested)));
  assert.equal(!mismatch.ok && mismatch.error.code, "invalid_request");
  assert.equal(requested.length, 0);
});

test("payment preview: reports unfunded source and destination accounts", async () => {
  const unfundedSource = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon({ source: () => json({}, 404) })));
  assert.equal(!unfundedSource.ok && unfundedSource.error.code, "unfunded_source");

  const unfundedDestination = await buildUnsignedTestnetPaymentPreview(
    SOURCE,
    intent(),
    options(horizon({ destination: () => json({}, 404) }))
  );
  assert.equal(!unfundedDestination.ok && unfundedDestination.error.code, "unfunded_destination");
});

test("payment preview: fails closed when the source balance cannot cover amount plus fee", async () => {
  const result = await buildUnsignedTestnetPaymentPreview(
    SOURCE,
    intent({ amount: "100" }),
    options(horizon({ source: () => json(sourceAccount({ balances: [{ asset_type: "native", balance: "100.0000000", selling_liabilities: "0" }] })) }))
  );
  assert.equal(!result.ok && result.error.code, "insufficient_source_balance");
});

test("payment preview: spends only XLM above reserve and offer liabilities at the exact stroop boundary", async () => {
  const source = sourceAccount({
    subentry_count: 4,
    balances: [{ asset_type: "native", balance: "100", selling_liabilities: "50" }],
  });
  const build = (amount: string) => buildUnsignedTestnetPaymentPreview(
    SOURCE,
    intent({ amount }),
    options(horizon({ source: () => json(source) })),
  );

  const atBoundary = await build("46.999985");
  assert.ok(atBoundary.ok, JSON.stringify(!atBoundary.ok && atBoundary.error));
  assert.equal(atBoundary.preview.spendableNativeBalance, "47");
  assert.equal(atBoundary.preview.minimumNativeReserve, "3");
  assert.equal(atBoundary.preview.nativeSellingLiabilities, "50");

  const overBoundary = await build("46.9999851");
  assert.equal(!overBoundary.ok && overBoundary.error.code, "insufficient_source_balance");
  assert.match(!overBoundary.ok ? overBoundary.error.message : "", /47 spendable XLM/);
});

test("payment preview: missing or malformed latest reserve blocks the preview", async () => {
  for (const ledger of [
    () => json({ _embedded: { records: [] } }),
    () => json({ _embedded: { records: [{ sequence: 654321, base_reserve_in_stroops: "bad" }] } }),
    () => json({ _embedded: { records: [{ sequence: 654321 }] } }, 503),
  ]) {
    const result = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon({ ledger })));
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error.message, /reserve/i);
  }
});

test("payment preview: handles fee lookup problems and surge fees", async () => {
  const missing = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon({ fees: () => json({ last_ledger_base_fee: "100" }) })));
  assert.equal(!missing.ok && missing.error.code, "fee_unavailable");

  const decimalFee = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon({ fees: () => json(feeStats("1.5")) })));
  assert.equal(!decimalFee.ok && decimalFee.error.code, "fee_unavailable");

  const surge = await buildUnsignedTestnetPaymentPreview(
    SOURCE,
    intent(),
    options(horizon({ fees: () => json(feeStats((MAX_PREVIEW_FEE_STROOPS + BigInt(1)).toString())) }))
  );
  assert.equal(!surge.ok && surge.error.code, "fee_too_high");

  const belowBase = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon({ fees: () => json(feeStats("100", "200")) })));
  assert.ok(belowBase.ok);
  assert.equal(belowBase.preview.feeStroops, "200");
});

test("payment preview: rejects malformed or mismatched Horizon account data", async () => {
  const cases: Array<() => Response> = [
    () => json(sourceAccount({ account_id: DESTINATION })),
    () => json(sourceAccount({ sequence: 42 })),
    () => json(sourceAccount({ sequence: "-1" })),
    () => json(sourceAccount({ balances: [] })),
    () => json(sourceAccount({ balances: [{ asset_type: "native", balance: 100, selling_liabilities: "0" }] })),
    () => new Response("not json", { status: 200 }),
  ];
  for (const source of cases) {
    const result = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon({ source })));
    assert.equal(!result.ok && result.error.code, "malformed_response");
  }
  const wrongDestination = await buildUnsignedTestnetPaymentPreview(
    SOURCE,
    intent(),
    options(horizon({ destination: () => json({ account_id: SOURCE }) }))
  );
  assert.equal(!wrongDestination.ok && wrongDestination.error.code, "malformed_response");
});

test("payment preview: reports Horizon HTTP and network errors as unavailable", async () => {
  const http = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon({ fees: () => json({}, 503) })));
  assert.equal(!http.ok && http.error.code, "horizon_unavailable");

  const network = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options((async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch));
  assert.equal(!network.ok && network.error.code, "horizon_unavailable");
});

test("payment preview: times out even when fetch ignores abort, and honours cancellation", async () => {
  const hanging = (() => new Promise<Response>(() => undefined)) as typeof fetch;
  const timedOut = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), { fetchImpl: hanging, now: () => NOW, timeoutMs: 5 });
  assert.equal(!timedOut.ok && timedOut.error.code, "horizon_unavailable");

  const controller = new AbortController();
  const pending = buildUnsignedTestnetPaymentPreview(SOURCE, intent(), { fetchImpl: hanging, now: () => NOW, signal: controller.signal });
  controller.abort();
  const cancelled = await pending;
  assert.equal(!cancelled.ok && cancelled.error.code, "cancelled");

  const preAborted = new AbortController();
  preAborted.abort();
  const requested: string[] = [];
  const early = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), { fetchImpl: horizon({}, requested), signal: preAborted.signal });
  assert.equal(!early.ok && early.error.code, "cancelled");
  assert.equal(requested.length, 0);
});

test("payment preview: rejects out-of-range validity windows", async () => {
  for (const validitySeconds of [0, 59, 901, 1.5]) {
    const result = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), { ...options(horizon()), validitySeconds });
    assert.equal(!result.ok && result.error.code, "invalid_request");
  }
});

test("payment preview decoder: rejects signed, multi-operation and unbounded envelopes while retaining issued-asset identity", () => {
  const source = Keypair.random();
  const account = () => new Account(source.publicKey(), "10");
  const payment = (asset = Asset.native()) => Operation.payment({ destination: DESTINATION, asset, amount: "1" });
  const build = (passphrase = STELLAR_TESTNET_PASSPHRASE, ops = [payment()], timebounds: { minTime: number; maxTime: number } | null = { minTime: 0, maxTime: 100 }) => {
    const builder = new TransactionBuilder(account(), { fee: "100", networkPassphrase: passphrase, ...(timebounds ? { timebounds } : {}) });
    for (const op of ops) builder.addOperation(op);
    if (!timebounds) builder.setTimeout(0);
    return builder.build();
  };

  const signed = build();
  signed.sign(source);
  assert.equal(decodeUnsignedTestnetPaymentXdr(signed.toXDR()).ok, false);
  assert.equal(decodeUnsignedTestnetPaymentXdr(build(undefined, [payment(), payment()]).toXDR()).ok, false);
  const issued = decodeUnsignedTestnetPaymentXdr(build(undefined, [payment(new Asset("USDC", ISSUER))]).toXDR());
  assert.ok(issued.ok);
  assert.deepEqual(issued.value.asset, { type: "issued", code: "USDC", issuer: ISSUER });
  // Unsigned envelope XDR does not encode a network passphrase, so a decoder
  // cannot distinguish networks; Testnet binding is enforced when building and
  // must be enforced again when a later milestone requests a signature.
  assert.equal(decodeUnsignedTestnetPaymentXdr(build(undefined, [payment()], null).toXDR()).ok, false);
  assert.equal(decodeUnsignedTestnetPaymentXdr("not-xdr").ok, false);
  assert.equal(decodeUnsignedTestnetPaymentXdr(build().toXDR()).ok, true);
});

test("payment preview review: requires acknowledgement, rejects expiry and tampering, and is not forgeable", async () => {
  const result = await buildUnsignedTestnetPaymentPreview(SOURCE, intent(), options(horizon()));
  assert.ok(result.ok);
  const { preview } = result;

  const notAcknowledged = confirmUnsignedPaymentReview(preview, { acknowledged: false, now: () => NOW });
  assert.equal(!notAcknowledged.ok && notAcknowledged.code, "not_acknowledged");

  const later = new Date((NOW_SECONDS + 300) * 1000);
  assert.equal(isUnsignedPaymentPreviewExpired(preview, later), true);
  assert.equal(isUnsignedPaymentPreviewExpired(preview, NOW), false);
  const expired = confirmUnsignedPaymentReview(preview, { acknowledged: true, now: () => later });
  assert.equal(!expired.ok && expired.code, "expired");

  const tampered = confirmUnsignedPaymentReview({ ...preview, amountStroops: "1" }, { acknowledged: true, now: () => NOW });
  assert.equal(!tampered.ok && tampered.code, "tampered");

  const reviewed = confirmUnsignedPaymentReview(preview, { acknowledged: true, now: () => NOW });
  assert.ok(reviewed.ok);
  assert.equal(isReviewedUnsignedTestnetPayment(reviewed.review), true);
  assert.equal(isReviewedUnsignedTestnetPayment({ ...reviewed.review }), false);
  assert.equal(isReviewedUnsignedTestnetPayment(JSON.parse(JSON.stringify(reviewed.review))), false);
  assert.equal(reviewed.review.preview.signed, false);
  assert.equal(reviewed.review.preview.submitted, false);
});
