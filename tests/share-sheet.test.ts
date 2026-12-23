import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Account, Keypair, MuxedAccount } from "@stellar/stellar-sdk";
import { createSep7Link } from "../src/lib/payments/sep7";
import {
  createTestnetPaymentRequest,
  paymentRequestFragment,
} from "../src/lib/payments/request";
import { receiptFragment } from "../src/lib/payments/receipt-link";
import { createVerifiedTestnetReceipt } from "../src/lib/payments/receipt";
import {
  CANONICAL_FEYO_ORIGIN,
  looksLikeSecretOrRecoveryPhrase,
  parseSharedInput,
  parseSharedRecipientFragment,
  shareOrCopy,
} from "../src/lib/payments/share";
import {
  verifyTestnetPayment,
  type ExpectedTestnetPayment,
  type TestnetHorizonVerificationClient,
} from "../src/lib/stellar/payment-verification";
import {
  STELLAR_TESTNET_HORIZON_URL,
  STELLAR_TESTNET_PASSPHRASE,
} from "../src/lib/stellar/network";

const RECIPIENT = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const SENDER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ISSUER = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const TX_HASH = "a".repeat(64);
const MUXED_RECIPIENT = new MuxedAccount(new Account(RECIPIENT, "0"), "42").accountId();
const SYNTHETIC_SECRET = Keypair.random().secret();
const RECOVERY_PHRASE_12 =
  "abandon ability able about above absent absorb abstract absurd abuse access accident";
const RECOVERY_PHRASE_24 = `${RECOVERY_PHRASE_12} ${RECOVERY_PHRASE_12}`;

async function makeReceiptUrl(origin = CANONICAL_FEYO_ORIGIN): Promise<string> {
  const expected: ExpectedTestnetPayment = {
    network: "testnet",
    transactionHash: TX_HASH,
    source: SENDER,
    destination: RECIPIENT,
    amountStroops: BigInt("125000000"),
    asset: { type: "native", code: "XLM" },
  };
  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  const client: TestnetHorizonVerificationClient = {
    horizonUrl: STELLAR_TESTNET_HORIZON_URL,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    getTransaction: async () =>
      jsonResponse({
        hash: TX_HASH,
        ledger: 500000,
        successful: true,
        created_at: "2026-12-20T12:00:00Z",
        source_account: SENDER,
        operation_count: 1,
      }),
    getOperations: async () =>
      jsonResponse({
        _embedded: {
          records: [
            {
              id: "1234567890",
              transaction_hash: TX_HASH,
              transaction_successful: true,
              source_account: SENDER,
              type: "payment",
              from: SENDER,
              to: RECIPIENT,
              amount: "12.5000000",
              asset_type: "native",
            },
          ],
        },
      }),
  };
  const verified = await verifyTestnetPayment(expected, {
    client,
    now: () => new Date("2026-12-20T12:01:00Z"),
  });
  assert.equal(verified.status, "verified");
  if (verified.status !== "verified") throw new Error("expected verified");
  const receipt = createVerifiedTestnetReceipt(verified.evidence);
  assert.ok(receipt);
  const fragment = receiptFragment(receipt);
  assert.ok(fragment);
  return `${origin}/app/receipt${fragment}`;
}

test("manifest registers /app/share as a GET share_target", () => {
  const raw = readFileSync(join(process.cwd(), "public/manifest.webmanifest"), "utf8");
  const manifest = JSON.parse(raw) as {
    share_target?: {
      action?: string;
      method?: string;
      params?: { title?: string; text?: string; url?: string };
    };
  };
  assert.deepEqual(manifest.share_target, {
    action: "/app/share",
    method: "GET",
    params: { title: "title", text: "text", url: "url" },
  });
});

test("parseSharedInput handles a shared Feyo payment request (native XLM and issued asset)", () => {
  const nativeReq = createTestnetPaymentRequest(RECIPIENT, "15.25");
  assert.ok(nativeReq.ok);
  const nativeUrl = `${CANONICAL_FEYO_ORIGIN}/app/requests${paymentRequestFragment(nativeReq.request)}`;

  const parsedNative = parseSharedInput({
    title: "Feyo Testnet payment request",
    url: nativeUrl,
  });
  assert.equal(parsedNative.kind, "request");
  assert.equal(parsedNative.source, "feyo");
  assert.equal(parsedNative.request.destination, RECIPIENT);
  assert.equal(parsedNative.request.amount, "15.25");
  assert.equal(parsedNative.request.asset, "XLM");
  assert.ok(parsedNative.reviewHref.startsWith("/app/requests#"));

  const issuedReq = createTestnetPaymentRequest(RECIPIENT, "42.00", {
    code: "USDC",
    issuer: ISSUER,
  });
  assert.ok(issuedReq.ok);
  const issuedUrl = `http://127.0.0.1:3100/app/requests${paymentRequestFragment(issuedReq.request)}`;
  const parsedIssued = parseSharedInput(
    { text: `Pay invoice ${issuedUrl}` },
    "http://127.0.0.1:3100",
  );
  assert.equal(parsedIssued.kind, "request");
  assert.deepEqual(parsedIssued.request.asset, { code: "USDC", issuer: ISSUER });
});

test("parseSharedInput handles a shared SEP-7 Testnet payment request", () => {
  const req = createTestnetPaymentRequest(RECIPIENT, "5");
  assert.ok(req.ok);
  const sep7 = createSep7Link(req.request) + "&msg=Coffee";
  const parsed = parseSharedInput({ text: sep7 });
  assert.equal(parsed.kind, "request");
  assert.equal(parsed.source, "sep7");
  assert.equal(parsed.request.destination, RECIPIENT);
  assert.equal(parsed.request.amount, "5");
  assert.equal(parsed.senderMessage, "Coffee");
});

test("parseSharedInput handles a shared Feyo receipt link", async () => {
  const receiptUrl = await makeReceiptUrl();
  const parsed = parseSharedInput({ url: receiptUrl });
  assert.equal(parsed.kind, "receipt");
  assert.equal(parsed.claim.expected.transactionHash, TX_HASH);
  assert.equal(parsed.claim.expected.source, SENDER);
  assert.equal(parsed.claim.expected.destination, RECIPIENT);
  assert.equal(parsed.claim.amount, "12.5");
  assert.ok(parsed.verifyHref.startsWith("/app/receipt#"));
});

test("parseSharedInput handles a shared Stellar G-address and muxed M-address", () => {
  const parsedG = parseSharedInput({
    title: "Feyo Testnet receiving address",
    text: RECIPIENT,
  });
  assert.equal(parsedG.kind, "address");
  assert.equal(parsedG.destination.address, RECIPIENT);
  assert.equal(parsedG.payHref, `/app#to=${encodeURIComponent(RECIPIENT)}`);

  const parsedM = parseSharedInput({ text: `  ${MUXED_RECIPIENT}  ` });
  assert.equal(parsedM.kind, "address");
  assert.equal(parsedM.destination.address, MUXED_RECIPIENT);
  assert.equal(parsedM.destination.baseAddress, RECIPIENT);
  assert.equal(parsedM.destination.muxedId, "42");
});

test("changed, tampered, or untrusted links are never shown as valid", async () => {
  const req = createTestnetPaymentRequest(RECIPIENT, "10");
  assert.ok(req.ok);
  const validFragment = paymentRequestFragment(req.request);
  const validReceiptUrl = await makeReceiptUrl();

  const tamperedCases = [
    // Extra field added to fragment
    `${CANONICAL_FEYO_ORIGIN}/app/requests${validFragment}&extra=1`,
    // Changed network to mainnet
    `${CANONICAL_FEYO_ORIGIN}/app/requests${validFragment.replace("network=testnet", "network=mainnet")}`,
    // Corrupted destination checksum inside link (must not downgrade or succeed)
    `${CANONICAL_FEYO_ORIGIN}/app/requests${validFragment.replace(RECIPIENT, RECIPIENT.slice(0, -1) + "A")}`,
    // Changed amount to invalid precision
    `${CANONICAL_FEYO_ORIGIN}/app/requests${validFragment.replace("amount=10", "amount=10.12345678")}`,
    // Untrusted origin carrying valid fragment
    `https://evil.example/app/requests${validFragment}`,
    // Unexpected query parameter
    `${CANONICAL_FEYO_ORIGIN}/app/requests?redirect=evil${validFragment}`,
    // Tampered receipt hash (shortened)
    validReceiptUrl.replace(TX_HASH, "a".repeat(63)),
    // Unknown Feyo route
    `${CANONICAL_FEYO_ORIGIN}/app/privacy#v=1`,
    // Broken link containing a valid G-address (must NOT extract bare address)
    `https://evil.example/pay?to=${RECIPIENT}`,
  ];

  for (const link of tamperedCases) {
    const result = parseSharedInput({ url: link });
    assert.equal(result.kind, "invalid", `Expected invalid for: ${link}`);
    const fromText = parseSharedInput({ text: link });
    assert.equal(fromText.kind, "invalid", `Expected invalid in text for: ${link}`);
  }
});

test("wrong or unsupported text is rejected clearly", () => {
  const badInputs = [
    { text: "hello friend, see you at 5pm" },
    { text: `send money to ${RECIPIENT} please` },
    { text: "0x1234567890abcdef" },
    { text: "a".repeat(5000) },
    { text: "bad\x00control" },
    {
      url: `${CANONICAL_FEYO_ORIGIN}/app/requests`,
      text: `https://other.example/foo`,
    },
  ];
  for (const input of badInputs) {
    const result = parseSharedInput(input);
    assert.equal(result.kind, "invalid");
  }
  assert.equal(parseSharedInput({}).kind, "empty");
});

test("secret keys and recovery phrases are always refused", () => {
  assert.equal(looksLikeSecretOrRecoveryPhrase(SYNTHETIC_SECRET), true);
  assert.equal(looksLikeSecretOrRecoveryPhrase(RECOVERY_PHRASE_12), true);
  assert.equal(looksLikeSecretOrRecoveryPhrase(RECOVERY_PHRASE_24), true);
  assert.equal(looksLikeSecretOrRecoveryPhrase(RECIPIENT), false);

  const secretInputs = [
    { text: SYNTHETIC_SECRET },
    { title: `Backup ${SYNTHETIC_SECRET}` },
    { url: `${CANONICAL_FEYO_ORIGIN}/app/requests#note=${encodeURIComponent(SYNTHETIC_SECRET)}` },
    { text: RECOVERY_PHRASE_12 },
    { text: RECOVERY_PHRASE_24 },
  ];
  for (const input of secretInputs) {
    const result = parseSharedInput(input);
    assert.equal(result.kind, "refused_secret");
  }
});

test("shareOrCopy uses Web Share API when supported and falls back to clipboard on desktop", async () => {
  const sharedCalls: ShareData[] = [];
  const copiedValues: string[] = [];

  // 1. Mobile / Web Share supported
  const shared = await shareOrCopy(
    {
      title: "Feyo Testnet payment request",
      url: `${CANONICAL_FEYO_ORIGIN}/app/requests#v=1`,
      copyValue: `${CANONICAL_FEYO_ORIGIN}/app/requests#v=1`,
      copyLabel: "Request link",
    },
    {
      canShare: () => true,
      share: async (data) => {
        sharedCalls.push(data);
      },
      clipboard: {
        writeText: async (v) => {
          copiedValues.push(v);
        },
      },
    },
  );
  assert.equal(shared.status, "shared");
  assert.equal(sharedCalls.length, 1);
  assert.equal(copiedValues.length, 0);

  // 2. User cancels native share sheet (AbortError) — does not overwrite clipboard
  const cancelled = await shareOrCopy(
    {
      title: "Feyo",
      url: `${CANONICAL_FEYO_ORIGIN}/app/requests#v=1`,
      copyValue: `${CANONICAL_FEYO_ORIGIN}/app/requests#v=1`,
    },
    {
      share: async () => {
        const err = new Error("User cancelled");
        err.name = "AbortError";
        throw err;
      },
      clipboard: {
        writeText: async (v) => {
          copiedValues.push(v);
        },
      },
    },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(copiedValues.length, 0);

  // 3. Desktop fallback (no navigator.share) -> copies to clipboard
  const copied = await shareOrCopy(
    {
      title: "Feyo Testnet receiving address",
      text: RECIPIENT,
      copyValue: RECIPIENT,
      copyLabel: "Receiving address",
    },
    {
      clipboard: {
        writeText: async (v) => {
          copiedValues.push(v);
        },
      },
    },
  );
  assert.equal(copied.status, "copied");
  assert.deepEqual(copiedValues, [RECIPIENT]);

  // 4. Refuses to share secret-like text
  const refused = await shareOrCopy(
    {
      title: "Secret",
      text: SYNTHETIC_SECRET,
      copyValue: SYNTHETIC_SECRET,
    },
    {
      share: async () => {
        assert.fail("must not call navigator.share for secret");
      },
      clipboard: {
        writeText: async () => {
          assert.fail("must not copy secret");
        },
      },
    },
  );
  assert.equal(refused.status, "refused");
});

test("parseSharedRecipientFragment validates #to=<address> strictly", () => {
  const okG = parseSharedRecipientFragment(`#to=${encodeURIComponent(RECIPIENT)}`);
  assert.ok(okG);
  assert.equal(okG.address, RECIPIENT);

  const okM = parseSharedRecipientFragment(`#to=${encodeURIComponent(MUXED_RECIPIENT)}`);
  assert.ok(okM);
  assert.equal(okM.muxedId, "42");

  assert.equal(parseSharedRecipientFragment(`#to=${SYNTHETIC_SECRET}`), null);
  assert.equal(parseSharedRecipientFragment(`#to=${RECIPIENT}&amount=10`), null);
  assert.equal(parseSharedRecipientFragment("#overview"), null);
});
