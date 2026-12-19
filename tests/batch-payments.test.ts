import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { buildUnsignedTestnetPaymentBatch, clearResolvedTestnetPaymentBatchAttempt, confirmUnsignedTestnetPaymentBatchReview, decodeUnsignedTestnetPaymentBatchXdr, MAX_BATCH_ROWS, parsePaymentBatchCsv, paymentBatchAttemptStorageKey, persistSignedTestnetPaymentBatchAttempt, readTestnetPaymentBatchAttempt, submitPersistedTestnetPaymentBatchAttempt, validateSignedTestnetPaymentBatch } from "../src/lib/payments/batch";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import { createTestnetHorizonVerificationClient, verifyTestnetPaymentBatch } from "../src/lib/stellar/payment-verification";
import { signReviewedTestnetPaymentBatch } from "../src/wallet/payment-signing";
import type { WalletProvider, WalletState } from "../src/wallet/types";

const SOURCE_KEYPAIR = Keypair.random();
const SOURCE = SOURCE_KEYPAIR.publicKey();
const DESTINATIONS = [
  "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
  "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ",
  "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
];
const ISSUER = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const csv = `recipient,amount,asset\n${DESTINATIONS[0]},1,XLM\n${DESTINATIONS[1]},2,XLM\n${DESTINATIONS[2]},3,XLM`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function account(address: string, balance = "100.0000000") {
  return { subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, account_id: address, sequence: "123", thresholds: { med_threshold: 1 }, signers: [{ key: address, type: "ed25519_public_key", weight: 1 }], balances: [
    { asset_type: "native", balance, selling_liabilities: "0" },
    { asset_type: "credit_alphanum4", asset_code: "USD", asset_issuer: ISSUER, balance: "100.0000000", selling_liabilities: "0.0000000", buying_liabilities: "0.0000000", limit: "922337203685.4775807", is_authorized: true },
  ] };
}

function horizonFetch(sourceBalance = "100.0000000") {
  return async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/ledgers?")) return json({ _embedded: { records: [{ sequence: 99, base_reserve_in_stroops: 5000000, closed_at: new Date().toISOString() }] } });
    if (url.endsWith("/fee_stats")) return json({ last_ledger_base_fee: "100", fee_charged: { p70: "150" } });
    const address = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return json(account(address, address === SOURCE ? sourceBalance : "10.0000000"));
  };
}

test("CSV handles BOM, reordered headers, quotes, blank lines, CRLF and exact totals", () => {
  const parsed = parsePaymentBatchCsv(`\uFEFFasset,recipient,amount\r\n\r\n"XLM","${DESTINATIONS[0]}","1.2500000"\r\n"USD:${ISSUER}","${DESTINATIONS[0]}","2"\r\n`);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.batch.rows.length, 2);
    assert.equal(parsed.batch.rows[0].amountStroops, BigInt(12_500_000));
    assert.deepEqual(parsed.batch.duplicateRows, [4]);
    assert.deepEqual(parsed.batch.totals.map(({ amount }) => amount), ["1.25", "2"]);
  }
});

test("CSV parsing refuses malformed quoting, columns, addresses, amounts, unknown assets and overflow rows", () => {
  for (const [input, field] of [
    ["recipient,amount,asset\n\"broken,1,XLM", "csv"],
    [`recipient,amount,asset\n${DESTINATIONS[0]},1,XLM,extra`, "csv"],
    ["recipient,amount,asset\nnot-an-address,1,XLM", "recipient"],
    [`recipient,amount,asset\n${DESTINATIONS[0]},1.00000001,XLM`, "amount"],
    [`recipient,amount,asset\n${DESTINATIONS[0]},1,UNKNOWN`, "asset"],
  ] as const) {
    const result = parsePaymentBatchCsv(input);
    assert.equal(result.ok, false);
    if (!result.ok) assert.ok(result.issues.some((issue) => issue.field === field));
  }
  const rows = Array.from({ length: MAX_BATCH_ROWS + 1 }, (_, index) => `${DESTINATIONS[index % DESTINATIONS.length]},1,XLM`).join("\n");
  const tooMany = parsePaymentBatchCsv(`recipient,amount,asset\n${rows}`);
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) assert.match(tooMany.issues[0].message, /at most 100/);
});

test("three-row batch reads all recipients, checks combined balance and decodes each operation", async () => {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => { urls.push(String(input)); return horizonFetch()(input); };
  const result = await buildUnsignedTestnetPaymentBatch(SOURCE, csv, { fetchImpl, now: () => new Date("2026-12-18T10:00:00Z") });
  assert.equal(result.ok, true, JSON.stringify(!result.ok && result));
  if (!result.ok) return;
  assert.equal(result.preview.rows.length, 3);
  assert.equal(result.preview.totalFeeStroops, "450");
  assert.equal(urls.filter((url) => url.includes("/accounts/")).length, 3);
  const decoded = decodeUnsignedTestnetPaymentBatchXdr(result.preview.unsignedXdr);
  assert.equal(decoded.ok, true);
  if (decoded.ok) assert.deepEqual(decoded.value.rows.map((row) => row.destination), DESTINATIONS);
  const tx = TransactionBuilder.fromXDR(result.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(tx instanceof Transaction);
  if (tx instanceof Transaction) assert.equal(tx.operations.length, 3);
});

test("any insufficient combined payer balance refuses the complete batch with a row number", async () => {
  const result = await buildUnsignedTestnetPaymentBatch(SOURCE, csv, { fetchImpl: horizonFetch("5.0000000") });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some((issue) => issue.rowNumber >= 2 && /combined XLM/i.test(issue.message)));
    assert.match(result.message, /entire batch was refused/);
  }
});

test("a missing recipient refuses the whole batch and identifies its CSV row", async () => {
  const fetchImpl: typeof fetch = async (input) => String(input).endsWith(`/accounts/${DESTINATIONS[1]}`)
    ? json({ detail: "not found" }, 404)
    : horizonFetch()(input);
  const result = await buildUnsignedTestnetPaymentBatch(SOURCE, csv, { fetchImpl });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some((issue) => issue.rowNumber === 3 && /does not exist/i.test(issue.message)));
    assert.match(result.message, /entire batch was refused/);
  }
});

test("ledger verification allocates each expected row to a distinct operation", async () => {
  const hash = "ab".repeat(32);
  const rows = [
    { destination: DESTINATIONS[0], amountStroops: BigInt(10_000_000), asset: { type: "native" as const, code: "XLM" as const } },
    { destination: DESTINATIONS[0], amountStroops: BigInt(10_000_000), asset: { type: "native" as const, code: "XLM" as const } },
    { destination: DESTINATIONS[1], amountStroops: BigInt(30_000_000), asset: { type: "native" as const, code: "XLM" as const } },
  ];
  const records = rows.map((row, index) => ({ id: String(400 + index), transaction_hash: hash, transaction_successful: true, source_account: SOURCE, type: "payment", from: SOURCE, to: row.destination, amount: row.amountStroops === BigInt(10_000_000) ? "1.0000000" : "3.0000000", asset_type: "native" }));
  const client = createTestnetHorizonVerificationClient({ fetchImpl: async (url) => String(url).endsWith(`/transactions/${hash}`)
    ? json({ hash, ledger: 42, successful: true, created_at: "2026-12-18T10:00:00Z", source_account: SOURCE, operation_count: 3 })
    : json({ _embedded: { records } }) });
  const expected = { network: "testnet" as const, transactionHash: hash, source: SOURCE, rows };
  const verified = await verifyTestnetPaymentBatch(expected, { client });
  assert.equal(verified.status, "verified");
  if (verified.status === "verified") assert.deepEqual(verified.evidence.map((entry) => entry.operationId), ["400", "401", "402"]);
  const missing = await verifyTestnetPaymentBatch(expected, { client: createTestnetHorizonVerificationClient({ fetchImpl: async (url) => String(url).endsWith(`/transactions/${hash}`)
    ? json({ hash, ledger: 42, successful: true, created_at: "2026-12-18T10:00:00Z", source_account: SOURCE, operation_count: 3 })
    : json({ _embedded: { records: records.map((row, index) => index === 1 ? { ...row, amount: "9.0000000" } : row) } }) }) });
  assert.equal(missing.status, "mismatched");
});

test("batch review and signing require explicit approval, current account, sequence and exact envelope", async () => {
  const built = await buildUnsignedTestnetPaymentBatch(SOURCE, csv, { fetchImpl: horizonFetch() });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(confirmUnsignedTestnetPaymentBatchReview(built.preview, { acknowledged: false }).ok, false);
  const review = confirmUnsignedTestnetPaymentBatchReview(built.preview, { acknowledged: true });
  assert.equal(review.ok, true);
  if (!review.ok) return;
  const walletState: WalletState = { status: "connected", account: { address: SOURCE, network: { network: "TESTNET", networkPassphrase: STELLAR_TESTNET_PASSPHRASE } }, error: null };
  const provider: WalletProvider = {
    isConnected: async () => ({ isConnected: true }),
    requestAccess: async () => ({ address: SOURCE }),
    getAddress: async () => ({ address: SOURCE }),
    getNetwork: async () => ({ network: "TESTNET", networkPassphrase: STELLAR_TESTNET_PASSPHRASE }),
    signTransaction: async (xdr) => {
      const tx = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
      assert.ok(tx instanceof Transaction);
      if (!(tx instanceof Transaction)) return { signedTxXdr: "", signerAddress: SOURCE };
      tx.sign(SOURCE_KEYPAIR);
      return { signedTxXdr: tx.toXDR(), signerAddress: SOURCE };
    },
  };
  const signed = await signReviewedTestnetPaymentBatch(review.review, provider, () => walletState, { approved: true, fetchImpl: horizonFetch() }, "Fixture wallet");
  assert.equal(signed.ok, true, JSON.stringify(!signed.ok && signed));
  if (signed.ok) {
    assert.equal(signed.submitted, false);
    assert.equal(validateSignedTestnetPaymentBatch(built.preview, signed.signedXdr), true);
  }
});

test("the signed batch must preserve every reviewed operation exactly", async () => {
  const result = await buildUnsignedTestnetPaymentBatch(SOURCE, csv, { fetchImpl: horizonFetch() });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const signed = TransactionBuilder.fromXDR(result.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(signed instanceof Transaction);
  if (!(signed instanceof Transaction)) return;
  signed.sign(SOURCE_KEYPAIR);
  assert.equal(validateSignedTestnetPaymentBatch(result.preview, signed.toXDR()), true);
  assert.equal(decodeUnsignedTestnetPaymentBatchXdr(signed.toXDR()).ok, false);

  const makeSignedVariant = (rows: typeof result.preview.rows) => {
    const builder = new TransactionBuilder(new Account(SOURCE, "123"), {
      fee: result.preview.feeStroops,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      timebounds: { minTime: Number(result.preview.minTime), maxTime: Number(result.preview.maxTime) },
    });
    for (const row of rows) builder.addOperation(Operation.payment({
      destination: row.destination,
      amount: row.amount,
      asset: row.asset.type === "native" ? Asset.native() : new Asset(row.asset.code, row.asset.issuer),
    }));
    const tx = builder.build();
    tx.sign(SOURCE_KEYPAIR);
    return tx.toXDR();
  };
  assert.equal(validateSignedTestnetPaymentBatch(result.preview, makeSignedVariant(result.preview.rows.slice(0, 2))), false);
  assert.equal(validateSignedTestnetPaymentBatch(result.preview, makeSignedVariant([...result.preview.rows, result.preview.rows[0]])), false);
  const changed = result.preview.rows.map((row, index) => index === 0 ? { ...row, destination: DESTINATIONS[1] } : row);
  assert.equal(validateSignedTestnetPaymentBatch(result.preview, makeSignedVariant(changed)), false);
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  const reviewed = confirmUnsignedTestnetPaymentBatchReview(result.preview, { acknowledged: true });
  assert.ok(reviewed.ok);
  if (!reviewed.ok) return;
  const saved = await persistSignedTestnetPaymentBatchAttempt(reviewed.review, signed.toXDR(), { storage, withLock: async (_name, work) => work() });
  assert.equal(saved.ok, true);
  assert.equal(readTestnetPaymentBatchAttempt(storage, SOURCE).status, "stored");
  assert.ok(values.has(paymentBatchAttemptStorageKey(SOURCE)));
  assert.ok(saved.ok);
  if (saved.ok) {
    const hash = saved.attempt.transactionHash;
    const calls: Array<{ url: string; method: string }> = [];
    let accepted = false;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (method === "POST") {
        assert.equal(new URLSearchParams(String(init?.body)).get("tx"), signed.toXDR());
        accepted = true;
        return json({ hash });
      }
      if (url.endsWith(`/transactions/${hash}`) && !accepted) return json({}, 404);
      if (!url.includes("/transactions/")) return horizonFetch()(input);
      if (url.endsWith(`/transactions/${hash}`)) return json({ hash, ledger: 99, successful: true, created_at: new Date(Number(result.preview.minTime) * 1000).toISOString(), source_account: SOURCE, operation_count: result.preview.rows.length });
      return json({ _embedded: { records: result.preview.rows.map((row, index) => ({
        id: String(900 + index), transaction_hash: hash, transaction_successful: true,
        source_account: SOURCE, type: "payment", from: SOURCE, to: row.destination,
        amount: row.amount, asset_type: "native",
      })) } });
    };
    const submitted = await submitPersistedTestnetPaymentBatchAttempt({
      withLock: async (_name, work) => work(),
      storage, source: SOURCE, confirmWallet: async () => true, fetchImpl,
      now: () => new Date(Number(result.preview.minTime) * 1000 + 5_000),
    });
    assert.equal(submitted.status, "verified");
    assert.equal(calls[0].method, "GET");
    assert.equal(calls.filter(call => call.method === "POST").length, 1);
    assert.equal(readTestnetPaymentBatchAttempt(storage, SOURCE).status, "stored");
    assert.equal(await clearResolvedTestnetPaymentBatchAttempt(storage, SOURCE, "verified", { withLock: async (_name, work) => work() }), false);
    assert.equal(await clearResolvedTestnetPaymentBatchAttempt(storage, SOURCE, submitted, { withLock: async (_name, work) => work() }), true);
    assert.equal(readTestnetPaymentBatchAttempt(storage, SOURCE).status, "empty");
  }
  values.set(paymentBatchAttemptStorageKey(SOURCE), JSON.stringify({ version: 4, source: SOURCE }));
  assert.equal(readTestnetPaymentBatchAttempt(storage, SOURCE).status, "invalid");
});
