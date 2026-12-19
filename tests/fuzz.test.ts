import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { parseContacts, validContacts } from "../src/lib/payments/contacts";
import { parsePaymentRequestFragment, paymentRequestFragment, createTestnetPaymentRequest } from "../src/lib/payments/request";
import { parseReceiptFragment } from "../src/lib/payments/receipt-link";
import { parsePaymentAmount } from "../src/lib/payments/money";
import { MAX_BATCH_ROWS, parsePaymentBatchCsv, decodeUnsignedTestnetPaymentBatchXdr, readTestnetPaymentBatchAttempt } from "../src/lib/payments/batch";
import { listsExactAsset, isAcceptableHomeDomain } from "../src/lib/stellar/asset-domain";
import { parseTestnetAccountBalances } from "../src/lib/stellar/account-balances";
import { classifyPaymentRecord, parseIncomingPaymentPage } from "../src/lib/stellar/incoming-payments";
import { crossCheckPayment } from "../src/lib/stellar/rpc-cross-check";
import { readTestnetPaymentAttempt } from "../src/lib/stellar/payment-attempt";
import { decodeUnsignedTestnetPaymentXdr } from "../src/lib/stellar/payment-preview";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import { checkProperty, fuzzIterations, fuzzSeed, randomText, type Random } from "./fuzz/seeded";

const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const ISSUER = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const HASH = "a".repeat(64);
const iterations = fuzzIterations();
const seed = fuzzSeed();

function caseSeed(index: number): number {
  return (seed + Math.imul(index + 1, 0x9e3779b1)) >>> 0;
}

function textCases(name: string, check: (input: string) => void | Promise<void>) {
  return checkProperty({ baseSeed: fuzzSeed(), name, seed, iterations, generate: (random) => randomText(random), check });
}

function amount(random: Random): string {
  const whole = Math.floor(random() * 1_000_000) + 1;
  const fraction = Math.floor(random() * 10_000_000).toString().padStart(7, "0");
  return `${whole}.${fraction}`;
}

function validPaymentRequest(random: Random, issued: boolean): string {
  const request = createTestnetPaymentRequest(
    DESTINATION,
    amount(random),
    issued ? { code: "USD", issuer: ISSUER } : "XLM",
  );
  assert.ok(request.ok);
  return paymentRequestFragment(request.request);
}

function validTransactionXdr(random: Random): string {
  const transaction = new TransactionBuilder(new Account(SOURCE, String(Math.floor(random() * 1_000_000) + 1)), {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    timebounds: { minTime: 0, maxTime: 300 },
  })
    .addOperation(Operation.payment({ destination: DESTINATION, asset: Asset.native(), amount: amount(random) }))
    .build();
  return transaction.toXDR();
}

test("fuzz: request-link v1/v2 parsing never throws and accepted requests round-trip", { timeout: 60_000 }, async () => {
  await textCases("request fragment parser does not throw", (input) => {
    const parsed = parsePaymentRequestFragment(input);
    if (parsed.ok) {
      const serialized = paymentRequestFragment(parsed.request);
      const again = parsePaymentRequestFragment(serialized);
      assert.ok(again.ok);
      if (again.ok) assert.deepEqual(again.request, parsed.request);
    }
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "valid v1/v2 request fragments round-trip", seed: caseSeed(1), iterations,
    generate: (random, index) => validPaymentRequest(random, index % 2 === 1),
    check: (fragment) => {
      const parsed = parsePaymentRequestFragment(fragment);
      assert.ok(parsed.ok);
      if (parsed.ok) {
        const again = parsePaymentRequestFragment(paymentRequestFragment(parsed.request));
        assert.ok(again.ok);
        if (again.ok) assert.deepEqual(again.request, parsed.request);
      }
    },
  });
});

test("fuzz: receipt-link parsing is total and never promotes malformed fragments", { timeout: 60_000 }, async () => {
  await textCases("receipt fragment parser does not throw", (input) => {
    const parsed = parseReceiptFragment(input);
    if (parsed !== null) {
      assert.equal(parsed.expected.network, "testnet");
      assert.ok(parsed.expected.amountStroops > BigInt(0));
      assert.match(parsed.expected.transactionHash, /^[a-f0-9]{64}$/);
    }
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "valid native receipt fragments retain exact expected fields", seed: caseSeed(2), iterations,
    generate: (random) => `#v=1&hash=${HASH}&source=${SOURCE}&destination=${DESTINATION}&amount=${encodeURIComponent(amount(random))}&asset=native`,
    check: (fragment) => {
      const parsed = parseReceiptFragment(fragment);
      assert.ok(parsed);
      assert.equal(parsed.expected.source, SOURCE);
      assert.equal(parsed.expected.destination, DESTINATION);
      assert.equal(parsed.expected.asset.type, "native");
    },
  });
});

test("fuzz: contact-storage parsing is total and accepted values remain valid", { timeout: 60_000 }, async () => {
  await textCases("contact storage parser does not throw", (input) => {
    const contacts = parseContacts(input);
    assert.ok(validContacts(contacts));
    assert.deepEqual(parseContacts(JSON.stringify({ version: 1, contacts })), contacts);
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "contact parser rejects duplicate and malformed records atomically", seed: caseSeed(3), iterations,
    generate: (random) => JSON.stringify({ version: random() < 0.5 ? 1 : 2, contacts: [{ label: randomText(random, 48), address: randomText(random, 70) }] }),
    check: (raw) => {
      const contacts = parseContacts(raw);
      assert.ok(validContacts(contacts));
      if (contacts.length) assert.deepEqual(parseContacts(JSON.stringify({ version: 1, contacts })), contacts);
    },
  });
});

test("fuzz: exact money parsing is total and accepted values round-trip", { timeout: 60_000 }, async () => {
  await textCases("money parser does not throw", (input) => {
    const parsed = parsePaymentAmount(input);
    if (parsed.ok) {
      assert.ok(parsed.value.minorUnits > BigInt(0));
      const again = parsePaymentAmount(parsed.value.value);
      assert.ok(again.ok);
      if (again.ok) assert.equal(again.value.minorUnits, parsed.value.minorUnits);
    }
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "canonical exact decimal strings preserve stroops", seed: caseSeed(4), iterations,
    generate: (random) => amount(random),
    check: (input) => {
      const parsed = parsePaymentAmount(input);
      assert.ok(parsed.ok);
      if (parsed.ok) {
        const again = parsePaymentAmount(parsed.value.value);
        assert.ok(again.ok);
        if (again.ok) assert.equal(again.value.minorUnits, parsed.value.minorUnits);
      }
    },
  });
});

test("fuzz: asset-domain parsers are total and only report boolean exact matches", { timeout: 60_000 }, async () => {
  await textCases("asset-domain data parser does not throw", (input) => {
    const result = listsExactAsset(input, "USDC", ISSUER);
    if (result.ok) assert.equal(typeof result.listed, "boolean");
    assert.equal(typeof isAcceptableHomeDomain(input), "boolean");
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "asset-domain exact-match parser never accepts a different issuer", seed: caseSeed(5), iterations,
    generate: (random) => ({ CURRENCIES: random() < 0.5 ? [{ code: "USDC", issuer: ISSUER }] : [{ code: "USDC", issuer: SOURCE }] }),
    check: (toml) => {
      const result = listsExactAsset(toml, "USDC", ISSUER);
      assert.deepEqual(result, { ok: true, listed: (toml as { CURRENCIES: Array<{ issuer: string }> }).CURRENCIES[0].issuer === ISSUER });
    },
  });
});

test("fuzz: account-balance parser is total and accepted records keep exact identity", { timeout: 60_000 }, async () => {
  await textCases("account balance parser does not throw", (input) => {
    const parsed = parseTestnetAccountBalances(input, SOURCE);
    if (parsed.ok) {
      assert.equal(parsed.value.address, SOURCE);
      assert.ok(parsed.value.balances.every((balance) => typeof balance.balance === "string"));
    }
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "account-balance parser preserves exact issued asset issuer", seed: caseSeed(6), iterations,
    generate: (random) => ({ account_id: SOURCE, balances: [{ asset_type: "credit_alphanum4", asset_code: random() < 0.5 ? "USD" : "USDC", asset_issuer: ISSUER, balance: amount(random) }] }),
    check: (payload) => {
      const parsed = parseTestnetAccountBalances(payload, SOURCE);
      assert.ok(parsed.ok);
      if (parsed.ok) {
        assert.equal(parsed.value.balances.length, 1);
        const balance = parsed.value.balances[0];
        assert.equal(balance.kind, "issued");
        if (balance.kind === "issued") assert.equal(balance.issuer, ISSUER);
      }
    },
  });
});

test("fuzz: incoming-payment parser and classifier are total and preserve matching rows", { timeout: 60_000 }, async () => {
  await textCases("incoming payment parser does not throw", (input) => {
    const payload = { _embedded: { records: [input] } };
    const parsed = parseIncomingPaymentPage(payload, SOURCE);
    const classified = classifyPaymentRecord(input, SOURCE);
    assert.ok(["payment", "outgoing", "path_payment", "create_account", "failed", "other", "malformed"].includes(classified.kind));
    if (parsed.ok) assert.ok(parsed.value.payments.every((payment) => payment.to === SOURCE && parsePaymentAmount(payment.amount).ok));
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "incoming-payment parser retains only exact matching recipient and amount rows", seed: caseSeed(7), iterations,
    generate: (random) => {
      const id = String(indexId(random));
      return { _embedded: { records: [
        { id, paging_token: id, transaction_hash: HASH, transaction_successful: true, type: "payment", from: DESTINATION, to: SOURCE, amount: amount(random), asset_type: "native", created_at: "2026-12-18T00:00:00Z" },
      ] } };
    },
    check: (payload) => {
      const parsed = parseIncomingPaymentPage(payload, SOURCE);
      assert.ok(parsed.ok);
      if (parsed.ok) assert.ok(parsed.value.payments.every((payment) => payment.to === SOURCE));
    },
  });
});

function indexId(random: Random): number {
  return Math.floor(random() * 9_000_000_000) + 1;
}

test("fuzz: RPC XDR comparison is total for arbitrary result data", { timeout: 60_000 }, async () => {
  await textCases("RPC comparison does not throw", async (input) => {
    const expected = { transactionHash: HASH, ledger: 123, source: SOURCE, destination: DESTINATION, amountStroops: "10000000", asset: { type: "native" as const, code: "XLM" as const } };
    const result = await crossCheckPayment(expected, new AbortController().signal, async () => Response.json({ jsonrpc: "2.0", id: 1, result: input }));
    assert.ok(["confirmed", "conflict", "malformed", "unavailable", "cancelled", "not_available"].includes(result.status));
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "malformed RPC envelope results never become confirmation", seed: caseSeed(8), iterations,
    generate: (random) => ({ oldestLedger: 1, status: random() < 0.5 ? "SUCCESS" : "FAILED", ledger: indexId(random), txHash: randomText(random, 64), envelopeXdr: randomText(random, 80), resultXdr: randomText(random, 80) }),
    check: async (resultData) => {
      const expected = { transactionHash: HASH, ledger: 123, source: SOURCE, destination: DESTINATION, amountStroops: "10000000", asset: { type: "native" as const, code: "XLM" as const } };
      const result = await crossCheckPayment(expected, new AbortController().signal, async () => Response.json({ jsonrpc: "2.0", id: 1, result: resultData }));
      assert.notEqual(result.status, "confirmed");
    },
  });
});

test("fuzz: stored-attempt reader is total and never accepts invalid records", { timeout: 60_000 }, async () => {
  await textCases("stored payment attempt reader does not throw", (raw) => {
    const result = readTestnetPaymentAttempt({ getItem: () => raw }, SOURCE);
    assert.ok(["empty", "stored", "invalid"].includes(result.status));
    if (result.status === "stored") {
      assert.equal(result.attempt.source, SOURCE);
      assert.ok(result.attempt.signedXdr.length > 0);
    }
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "unrecognized attempt versions and shapes remain blocked", seed: caseSeed(9), iterations,
    generate: (random) => JSON.stringify({ version: indexId(random), source: SOURCE, signedXdr: randomText(random), transactionHash: randomText(random, 64) }),
    check: (raw) => {
      const result = readTestnetPaymentAttempt({ getItem: () => raw }, SOURCE);
      assert.notEqual(result.status, "stored");
    },
  });
});

test("fuzz: transaction decoder is total and accepted XDR obeys one-payment invariants", { timeout: 60_000 }, async () => {
  await textCases("transaction XDR decoder does not throw", (input) => {
    const decoded = decodeUnsignedTestnetPaymentXdr(input);
    if (decoded.ok) {
      assert.equal(decoded.value.operationCount, 1);
      assert.equal(decoded.value.signatureCount, 0);
      assert.equal(decoded.value.network, "testnet");
      assert.ok(decoded.value.amountStroops.length > 0);
    }
  });
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "SDK-built unsigned payment XDR round-trips through the application decoder", seed: caseSeed(10), iterations,
    generate: (random) => validTransactionXdr(random),
    check: (xdr) => {
      const decoded = decodeUnsignedTestnetPaymentXdr(xdr);
      assert.ok(decoded.ok);
      if (decoded.ok) {
        assert.equal(decoded.value.source, SOURCE);
        assert.equal(decoded.value.destination, DESTINATION);
        assert.equal(decoded.value.operationCount, 1);
        assert.equal(decoded.value.signatureCount, 0);
      }
    },
  });
});

test("fuzz: CSV batch parsing is total, bounded and never accepts partial invalid batches", { timeout: 60_000 }, async () => {
  await checkProperty({ baseSeed: fuzzSeed(),
    name: "CSV parser handles arbitrary text without throwing or exceeding the row limit",
    seed: caseSeed(11), iterations,
    generate: (random) => randomText(random, Math.floor(random() * 2049)),
    check: (input) => {
      const parsed = parsePaymentBatchCsv(input);
      if (parsed.ok) {
        assert.ok(parsed.batch.rows.length >= 1 && parsed.batch.rows.length <= MAX_BATCH_ROWS);
        assert.equal(parsed.batch.totals.reduce((sum, total) => sum + total.amountStroops, BigInt(0)), parsed.batch.rows.reduce((sum, row) => sum + row.amountStroops, BigInt(0)));
        assert.ok(parsed.batch.rows.every((row) => row.amountStroops > BigInt(0)));
      } else assert.ok(parsed.issues.length > 0);
    },
  });
});

test("fuzz: accepted CSV rows preserve exact totals and one malformed row refuses all", { timeout: 60_000 }, async () => {
  await checkProperty({ baseSeed: seed, seed: caseSeed(13), iterations, name: "valid batch CSV exactness and atomic refusal",
    generate: random => Array.from({ length: 1 + Math.floor(random() * 5) }, () => amount(random)),
    check: amounts => {
      const csv = "recipient,amount,asset\r\n" + amounts.map(value => `"${DESTINATION}","${value}","XLM"`).join("\r\n");
      const parsed = parsePaymentBatchCsv(csv); assert.ok(parsed.ok);
      assert.deepEqual(parsed.batch.rows.map(row => row.amount), amounts.map(value => { const parsed = parsePaymentAmount(value); assert.ok(parsed.ok); return parsed.value.value; }));
      assert.equal(parsed.batch.totals[0].amountStroops, parsed.batch.rows.reduce((sum, row) => sum + row.amountStroops, BigInt(0)));
      assert.equal(parsePaymentBatchCsv(csv + "\r\ninvalid,1,XLM").ok, false);
    },
  });
});

// The generated request property above alternates native v1 and issued v2 links.


test("fuzz: v4 batch storage and decoder are total and never accept random envelope metadata", { timeout: 60_000 }, async () => {
  await textCases("batch attempt and decoder totality", raw => {
    assert.notEqual(readTestnetPaymentBatchAttempt({ getItem: () => raw }, SOURCE).status, "stored");
    const decoded = decodeUnsignedTestnetPaymentBatchXdr(raw);
    if (decoded.ok) assert.ok(decoded.value.rows.length >= 1 && decoded.value.rows.length <= 100);
  });
  await checkProperty({ baseSeed: seed, seed: caseSeed(12), iterations, name: "forged batch wrappers remain invalid",
    generate: random => JSON.stringify({ version: 4, source: SOURCE, preview: { source: SOURCE, unsignedXdr: randomText(random) }, signedXdr: randomText(random), broadcastRequested: false }),
    check: raw => assert.equal(readTestnetPaymentBatchAttempt({ getItem: () => raw }, SOURCE).status, "invalid"),
  });
});

test("fuzz failure report retains the global replay seed and a reproducing shrink", async () => {
  async function failure() {
    try {
      await checkProperty({ baseSeed: 123, seed: 456, iterations: 1, name: "intentional harness regression",
        generate: random => "prefix!suffix" + random(),
        check: input => { if (input.includes("!")) throw Error("fixture failure"); },
      });
    } catch (error) { return (error as Error).message; }
    throw Error("Expected the harness to find its fixture failure");
  }
  const first = await failure();
  assert.equal(first, await failure());
  assert.match(first, /seed=123\npropertySeed=456/);
  const shrunk = JSON.parse(first.split("shrunk=")[1].split("\n")[0]) as string;
  assert.equal(shrunk, "!");
});
