import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { VerifiedPaymentReceipt } from "../src/components/payment/VerifiedPaymentReceipt";
import {
  createVerifiedTestnetReceipt,
  isVerifiedTestnetReceipt,
  shareableTestnetReceipt,
} from "../src/lib/payments/receipt";
import {
  verifyTestnetPayment,
  type ExpectedTestnetPayment,
  type TestnetHorizonVerificationClient,
} from "../src/lib/stellar/payment-verification";
import {
  STELLAR_TESTNET_HORIZON_URL,
  STELLAR_TESTNET_PASSPHRASE,
} from "../src/lib/stellar/network";

const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const ISSUER = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const HASH = "ab".repeat(32);

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

async function resultFor(options: { issued?: boolean; destination?: string; amount?: string } = {}) {
  const amount = options.amount ?? "12.5000000";
  const expected: ExpectedTestnetPayment = {
    network: "testnet",
    transactionHash: HASH,
    source: SOURCE,
    destination: DESTINATION,
    amountStroops: BigInt("125000000"),
    asset: options.issued ? { type: "issued", code: "USDC", issuer: ISSUER } : { type: "native", code: "XLM" },
  };
  const client: TestnetHorizonVerificationClient = {
    horizonUrl: STELLAR_TESTNET_HORIZON_URL,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    getTransaction: async () => response({
      hash: HASH, ledger: 123456, successful: true, created_at: "2026-11-20T10:00:00Z",
      source_account: SOURCE, operation_count: 1,
    }),
    getOperations: async () => response({ _embedded: { records: [{
      id: "987654321", transaction_hash: HASH, transaction_successful: true,
      source_account: SOURCE, type: "payment", from: SOURCE,
      to: options.destination ?? DESTINATION, amount,
      asset_type: options.issued ? "credit_alphanum4" : "native",
      ...(options.issued ? { asset_code: "USDC", asset_issuer: ISSUER } : {}),
    }] } }),
  };
  return verifyTestnetPayment(expected, { client, now: () => new Date("2026-11-20T10:01:00.000Z") });
}

test("verified network evidence creates an exact local receipt and a redacted shareable copy", async () => {
  const result = await resultFor();
  assert.equal(result.status, "verified");
  if (result.status !== "verified") return;

  const receipt = createVerifiedTestnetReceipt(result.evidence);
  assert.ok(receipt);
  assert.equal(isVerifiedTestnetReceipt(receipt), true);
  assert.equal(receipt.amount, "12.5");
  assert.equal(receipt.ledger, 123456);
  assert.equal(receipt.ledgerClosedAt, "2026-11-20T10:00:00Z");
  assert.equal(receipt.verifiedAt, "2026-11-20T10:01:00.000Z");
  assert.deepEqual(receipt.asset, { type: "native", code: "XLM" });

  const shareable = shareableTestnetReceipt(receipt);
  assert.ok(shareable);
  assert.match(shareable, /Amount: 12\.5 XLM/);
  assert.match(shareable, new RegExp(`Transaction hash: ${HASH}`));
  assert.match(shareable, new RegExp(`Ledger link: https://stellar.expert/explorer/testnet/tx/${HASH}`));
  assert.match(shareable, /Source: GBBD47…LLFLA5/);
  assert.match(shareable, /Destination: GCEZWK…S674JZ/);
  assert.doesNotMatch(shareable, new RegExp(SOURCE));
  assert.doesNotMatch(shareable, new RegExp(DESTINATION));
  assert.match(shareable, /hash can reveal both public wallet addresses/);

  const html = renderToStaticMarkup(<VerifiedPaymentReceipt evidence={result.evidence} />);
  assert.match(html, /Testnet payment record/);
  assert.match(html, /12\.5 XLM/);
  assert.match(html, new RegExp(SOURCE));
  assert.match(html, /Copy shareable receipt/);
});

test("issued-asset receipt retains the exact issuer in both local and shared records", async () => {
  const result = await resultFor({ issued: true });
  assert.equal(result.status, "verified");
  if (result.status !== "verified") return;
  const receipt = createVerifiedTestnetReceipt(result.evidence);
  assert.ok(receipt);
  assert.deepEqual(receipt.asset, { type: "issued", code: "USDC", issuer: ISSUER });
  assert.match(shareableTestnetReceipt(receipt) ?? "", new RegExp(`Asset issuer: ${ISSUER}`));
});

test("drafts, copied evidence, forged receipts and mismatched payments cannot create a verified receipt", async () => {
  const verified = await resultFor();
  assert.equal(verified.status, "verified");
  if (verified.status !== "verified") return;
  for (const value of [null, { state: "draft" }, { state: "signed" }, { state: "submitted" }, { ...verified.evidence }]) {
    assert.equal(createVerifiedTestnetReceipt(value), null);
    assert.equal(renderToStaticMarkup(<VerifiedPaymentReceipt evidence={value} />), "");
  }
  const receipt = createVerifiedTestnetReceipt(verified.evidence);
  assert.ok(receipt);
  assert.equal(shareableTestnetReceipt({ ...receipt }), null);

  const mismatch = await resultFor({ destination: ISSUER });
  assert.equal(mismatch.status, "mismatched");
  assert.equal(createVerifiedTestnetReceipt(mismatch), null);
  assert.equal(renderToStaticMarkup(<VerifiedPaymentReceipt evidence={mismatch} />), "");
});

test("receipt links round trip trusted payments and reject extra, malformed or ambiguous fields",async()=>{
  const {receiptFragment,parseReceiptFragment}=await import("../src/lib/payments/receipt-link.js");
  for(const issued of [false,true]){
    const verified=await resultFor({issued});
    assert.ok(verified.status==="verified");
    const receipt=createVerifiedTestnetReceipt(verified.evidence);
    assert.ok(receipt);
    const fragment=receiptFragment(receipt);
    assert.ok(fragment);
    assert.equal(receiptFragment({...receipt}),null);
    const claim=parseReceiptFragment(fragment);
    assert.deepEqual(claim?.expected.asset,receipt.asset);
    assert.equal(claim?.expected.amountStroops,BigInt(125000000));
    assert.equal(claim?.expected.transactionHash,HASH);
    for(const invalid of [fragment+"&status=verified",fragment+"&v=1",fragment.replace("v=1&",""),fragment.replace("v=1","v=2"),fragment.replace("amount=12.5","amount=%ZZ"),fragment+"a".repeat(513),fragment.replace(SOURCE,"bad"),fragment+"&ledger=1",fragment+"&issuer="+ISSUER])assert.equal(parseReceiptFragment(invalid),null);
  }
});
