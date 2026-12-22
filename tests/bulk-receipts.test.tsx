import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { VerifiedPaymentReceipt } from "../src/components/payment/VerifiedPaymentReceipt";
import {
  checkBulkReceipts,
  exportBulkReceiptsCsv,
  MAX_BULK_RECEIPTS,
  parseBulkReceiptInput,
  receiptLiveCheckUrl,
  sanitizeCsvCell,
} from "../src/lib/payments/bulk-receipts";
import { createVerifiedTestnetReceipt } from "../src/lib/payments/receipt";
import { parseReceiptFragment, receiptFragment } from "../src/lib/payments/receipt-link";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import {
  verifyTestnetPayment,
  type ExpectedTestnetPayment,
  type TestnetHorizonVerificationClient,
} from "../src/lib/stellar/payment-verification";

const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const HASH_1 = "ab".repeat(32);
const HASH_2 = "cd".repeat(32);
const HASH_3 = "ef".repeat(32);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function makeClient(hash = HASH_1): TestnetHorizonVerificationClient {
  return {
    horizonUrl: STELLAR_TESTNET_HORIZON_URL,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    getTransaction: async () => jsonResponse({
      hash,
      ledger: 123456,
      successful: true,
      created_at: "2026-12-20T10:00:00Z",
      source_account: SOURCE,
      operation_count: 1,
    }),
    getOperations: async () => jsonResponse({
      _embedded: {
        records: [
          {
            id: "987654321",
            transaction_hash: hash,
            transaction_successful: true,
            source_account: SOURCE,
            type: "payment",
            from: SOURCE,
            to: DESTINATION,
            amount: "12.5000000",
            asset_type: "native",
          },
        ],
      },
    }),
  };
}

/**
 * Decodes an offline byte-mode QR SVG rendered by `PaymentQr` (ECC L, mask 000)
 * back into its UTF-8 string payload so tests verify the printed SVG directly.
 */
function decodeQrSvgPayload(svgHtml: string): string {
  const viewBoxMatch = /viewBox="0 0 (\d+) \d+"/.exec(svgHtml);
  assert.ok(viewBoxMatch, "QR SVG must include viewBox");
  const totalSide = Number(viewBoxMatch[1]);
  const side = totalSide - 8;
  const version = (side - 17) / 4;
  assert.ok(Number.isInteger(version) && version >= 1 && version <= 20);

  const matrix = Array.from({ length: side }, () => Array<boolean>(side).fill(false));
  const rectRegex = /<rect\b([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = rectRegex.exec(svgHtml)) !== null) {
    const attrs = match[1];
    if (!/fill="#000"/.test(attrs)) continue;
    const xMatch = /\bx="(\d+)"/.exec(attrs);
    const yMatch = /\by="(\d+)"/.exec(attrs);
    if (!xMatch || !yMatch) continue;
    const x = Number(xMatch[1]) - 4;
    const y = Number(yMatch[1]) - 4;
    if (x >= 0 && x < side && y >= 0 && y < side) matrix[y][x] = true;
  }

  const reserved = Array.from({ length: side }, () => Array<boolean>(side).fill(false));
  const reserve = (x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < side && y < side) reserved[y][x] = true;
  };
  for (let i = 0; i < side; i += 1) { reserve(6, i); reserve(i, 6); }
  for (const [cx, cy] of [[3, 3], [side - 4, 3], [3, side - 4]]) {
    for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) reserve(cx + dx, cy + dy);
  }
  if (version >= 2) {
    const coords = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
      [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54],
      [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70],
      [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90]][version];
    for (const x of coords) for (const y of coords) {
      if ((x === 6 && (y === 6 || y === side - 7)) || (x === side - 7 && y === 6)) continue;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) reserve(x + dx, y + dy);
    }
  }
  for (let i = 0; i < 9; i += 1) if (i !== 6) { reserve(8, i); reserve(i, 8); }
  for (let i = 0; i < 8; i += 1) { reserve(side - 1 - i, 8); reserve(8, side - 1 - i); }
  reserve(8, side - 8);
  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const x = side - 11 + (i % 3);
      const y = Math.floor(i / 3);
      reserve(x, y);
      reserve(y, x);
    }
  }

  const bits: number[] = [];
  for (let right = side - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < side; vertical += 1) {
      const y = ((right + 1) & 2) === 0 ? side - 1 - vertical : vertical;
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        if (reserved[y][x]) continue;
        const bit = (matrix[y][x] ? 1 : 0) ^ ((x + y + 1) % 2);
        bits.push(bit);
      }
    }
  }

  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) byte = (byte << 1) | bits[i + b];
    codewords.push(byte);
  }

  const ecc = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28];
  const blocks = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8];
  let rawBits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const n = Math.floor(version / 7) + 2;
    rawBits -= (25 * n - 10) * n - 55;
  }
  if (version >= 7) rawBits -= 36;
  const totalCodewords = Math.floor(rawBits / 8);
  const count = blocks[version];
  const parity = ecc[version];
  const shortCount = count - (totalCodewords % count);
  const shortLen = Math.floor(totalCodewords / count);
  const dataPerShort = shortLen - parity;

  const dataBlocks = Array.from({ length: count }, () => [] as number[]);
  let cwIndex = 0;
  for (let row = 0; row < dataPerShort; row += 1) {
    for (let b = 0; b < count; b += 1) dataBlocks[b].push(codewords[cwIndex++]);
  }
  for (let b = shortCount; b < count; b += 1) {
    dataBlocks[b].push(codewords[cwIndex++]);
  }
  const dataBytes = dataBlocks.flat();
  const dataBits: number[] = [];
  for (const byte of dataBytes) {
    for (let b = 7; b >= 0; b -= 1) dataBits.push((byte >>> b) & 1);
  }
  const readBits = (start: number, length: number) => {
    let val = 0;
    for (let i = 0; i < length; i += 1) val = (val << 1) | dataBits[start + i];
    return val;
  };
  assert.equal(readBits(0, 4), 4, "expected QR byte mode");
  const lenBits = version <= 9 ? 8 : 16;
  const byteLen = readBits(4, lenBits);
  const payload = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i += 1) {
    payload[i] = readBits(4 + lenBits + i * 8, 8);
  }
  return new TextDecoder().decode(payload);
}

test("printed receipt QR code decodes to the exact live-check receipt URL", async () => {
  const expected: ExpectedTestnetPayment = {
    network: "testnet",
    transactionHash: HASH_1,
    source: SOURCE,
    destination: DESTINATION,
    amountStroops: BigInt("125000000"),
    asset: { type: "native", code: "XLM" },
  };
  const verified = await verifyTestnetPayment(expected, {
    client: makeClient(HASH_1),
    now: () => new Date("2026-12-21T10:01:00.000Z"),
  });
  assert.equal(verified.status, "verified");
  if (verified.status !== "verified") return;

  const receipt = createVerifiedTestnetReceipt(verified.evidence);
  assert.ok(receipt);
  const expectedUrl = receiptLiveCheckUrl(receipt, "https://feyo-silk.vercel.app");
  assert.equal(
    expectedUrl,
    `https://feyo-silk.vercel.app/app/receipt${receiptFragment(receipt)}`,
  );

  const html = renderToStaticMarkup(
    <VerifiedPaymentReceipt evidence={verified.evidence} liveCheckOrigin="https://feyo-silk.vercel.app" />,
  );
  assert.match(html, /A printed copy is not proof/);
  assert.match(html, /2026-12-21T10:01:00\.000Z/);
  assert.match(html, new RegExp(SOURCE));
  assert.match(html, new RegExp(DESTINATION));

  const qrSegment = /data-testid="verified-receipt-qr">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(qrSegment);
  const decoded = decodeQrSvgPayload(qrSegment[1]);
  assert.equal(decoded, expectedUrl);
  assert.ok(parseReceiptFragment(new URL(decoded).hash));
});

test("bulk parser enforces 50-link limit, isolates bad links and marks duplicate hashes", () => {
  const link1 = `https://feyo-silk.vercel.app/app/receipt#v=1&hash=${HASH_1}&source=${SOURCE}&destination=${DESTINATION}&amount=5&asset=native`;
  const link2 = `/app/receipt#v=1&hash=${HASH_2}&source=${SOURCE}&destination=${DESTINATION}&amount=7&asset=native`;
  const tooMany = Array.from({ length: MAX_BULK_RECEIPTS + 1 }, () => link1).join("\n");
  assert.equal(parseBulkReceiptInput(tooMany).ok, false);

  const parsed = parseBulkReceiptInput(`${link1}\nbad-link\n${link1}\n${link2}`);
  assert.ok(parsed.ok);
  assert.equal(parsed.items.length, 4);
  assert.equal(parsed.items[0].status, "pending");
  assert.equal(parsed.items[1].status, "invalid_link");
  assert.equal(parsed.items[2].status, "duplicate");
  assert.equal(parsed.items[2].duplicateOfLine, 1);
  assert.equal(parsed.items[3].status, "pending");
});

test("bulk checker handles bad links, slows down on HTTP 429 and supports cancellation", async () => {
  const link1 = `/app/receipt#v=1&hash=${HASH_1}&source=${SOURCE}&destination=${DESTINATION}&amount=5&asset=native`;
  const link2 = `/app/receipt#v=1&hash=${HASH_2}&source=${SOURCE}&destination=${DESTINATION}&amount=7&asset=native`;
  const link3 = `/app/receipt#v=1&hash=${HASH_3}&source=${SOURCE}&destination=${DESTINATION}&amount=9&asset=native`;

  const parsed = parseBulkReceiptInput(`${link1}\nnot-a-receipt\n${link1}\n${link2}\n${link3}`);
  assert.ok(parsed.ok);

  let hash2Attempts = 0;
  const results = await checkBulkReceipts(parsed.items, {
    concurrency: 2,
    baseBackoffMs: 15,
    verifyImpl: async (expected) => {
      if (expected.transactionHash === HASH_2 && hash2Attempts === 0) {
        hash2Attempts += 1;
        return {
          status: "unavailable",
          network: "testnet",
          transactionHash: expected.transactionHash,
          stage: "transaction",
          httpStatus: 429,
          message: "Testnet Horizon could not provide transaction evidence (HTTP 429).",
        };
      }
      if (expected.transactionHash === HASH_3) {
        return {
          status: "unavailable",
          network: "testnet",
          transactionHash: expected.transactionHash,
          stage: "transaction",
          httpStatus: 503,
          message: "Testnet Horizon could not provide transaction evidence (HTTP 503).",
        };
      }
      return verifyTestnetPayment(expected, {
        client: {
          horizonUrl: STELLAR_TESTNET_HORIZON_URL,
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          getTransaction: async () => jsonResponse({
            hash: expected.transactionHash,
            ledger: 200,
            successful: true,
            created_at: "2026-12-20T10:00:00Z",
            source_account: SOURCE,
            operation_count: 1,
          }),
          getOperations: async () => jsonResponse({
            _embedded: {
              records: [
                {
                  id: "444",
                  transaction_hash: expected.transactionHash,
                  transaction_successful: true,
                  source_account: SOURCE,
                  type: "payment",
                  from: SOURCE,
                  to: DESTINATION,
                  amount: expected.transactionHash === HASH_1 ? "5.0000000" : "7.0000000",
                  asset_type: "native",
                },
              ],
            },
          }),
        },
        now: () => new Date("2026-12-21T10:05:00.000Z"),
      });
    },
  });

  assert.equal(results[0].status, "verified");
  assert.equal(results[1].status, "invalid_link");
  assert.equal(results[2].status, "duplicate");
  assert.equal(results[3].status, "verified");
  assert.equal(results[4].status, "could_not_check");
  assert.equal(hash2Attempts, 1);

  // Cancellation stops pending checks cleanly.
  const cancelParsed = parseBulkReceiptInput(`${link1}\n${link2}\n${link3}`);
  assert.ok(cancelParsed.ok);
  const controller = new AbortController();
  const cancelledResults = await checkBulkReceipts(cancelParsed.items, {
    concurrency: 1,
    signal: controller.signal,
    verifyImpl: async () => {
      controller.abort();
      return {
        status: "unavailable",
        network: "testnet",
        transactionHash: HASH_1,
        stage: "transaction",
        message: "Cancelled",
      };
    },
  });
  assert.ok(cancelledResults.every((item) => item.status === "cancelled"));
});

test("bulk CSV export prevents formula injection and distinguishes could not check from verified", () => {
  assert.equal(sanitizeCsvCell("=CMD('calc')"), "'=CMD('calc')");
  assert.equal(sanitizeCsvCell("+1+1"), "'+1+1");
  assert.equal(sanitizeCsvCell("-1+1"), "'-1+1");
  assert.equal(sanitizeCsvCell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(sanitizeCsvCell("  =1+1"), "'  =1+1");
  assert.equal(sanitizeCsvCell("\t=1+1"), "'\t=1+1");
  assert.equal(sanitizeCsvCell("normal"), "normal");

  const csv = exportBulkReceiptsCsv([
    {
      lineNumber: 1,
      input: "=HYPERLINK(\"https://evil.test\",\"click\")",
      status: "invalid_link",
      message: "Not a valid Feyo Testnet receipt link.",
    },
    {
      lineNumber: 2,
      input: `/app/receipt#v=1&hash=${HASH_1}&source=${SOURCE}&destination=${DESTINATION}&amount=5&asset=native`,
      status: "could_not_check",
      transactionHash: HASH_1,
      amount: "5",
      assetCode: "XLM",
      source: SOURCE,
      destination: DESTINATION,
      message: "Could not check: Testnet Horizon could not provide transaction evidence (HTTP 503).",
    },
  ]);

  assert.match(csv, /^"\ufeff|"line"/);
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"Could not check"/);
  assert.doesNotMatch(csv.split("\r\n")[2], /"Checked match|"verified"/i);
});
