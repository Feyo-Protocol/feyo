import { csvText } from "./csv";
import { parseReceiptFragment, receiptFragment } from "./receipt-link";
import { createVerifiedTestnetReceipt, type VerifiedTestnetReceipt } from "./receipt";
import {
  verifyTestnetPaymentWithTimeout,
  type ExpectedTestnetPayment,
  type TestnetHorizonVerificationClient,
  type TestnetPaymentVerificationResult,
} from "../stellar/payment-verification";

export const MAX_BULK_RECEIPTS = 50;
export const DEFAULT_BULK_CONCURRENCY = 3;
const DEFAULT_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 16_000;
const MAX_429_RETRIES = 2;

const FORMULA_PREFIX = /^[\s\t\r\n]*[=+\-@|%＝＋－＠\t\r]/;

/**
 * Escapes cells that a spreadsheet could interpret as a formula or command.
 * Prepends a single quote before passing to RFC-4180 quoting.
 */
export function sanitizeCsvCell(value: string): string {
  if (FORMULA_PREFIX.test(value) || value.startsWith("'")) {
    return `'${value}`;
  }
  return value;
}

export function receiptLiveCheckUrl(receipt: VerifiedTestnetReceipt, origin: string): string | null {
  const fragment = receiptFragment(receipt);
  if (!fragment) return null;
  const trimmedOrigin = origin.replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+$/.test(trimmedOrigin)) return null;
  return `${trimmedOrigin}/app/receipt${fragment}`;
}

export type BulkReceiptStatus =
  | "pending"
  | "checking"
  | "verified"
  | "duplicate"
  | "invalid_link"
  | "not_found"
  | "failed"
  | "mismatched"
  | "malformed"
  | "could_not_check"
  | "cancelled";

export interface BulkReceiptItem {
  readonly lineNumber: number;
  readonly input: string;
  readonly status: BulkReceiptStatus;
  readonly message: string;
  readonly duplicateOfLine?: number;
  readonly transactionHash?: string;
  readonly source?: string;
  readonly destination?: string;
  readonly amount?: string;
  readonly assetCode?: string;
  readonly assetIssuer?: string;
  readonly ledger?: number;
  readonly ledgerClosedAt?: string;
  readonly verifiedAt?: string;
  readonly expected?: ExpectedTestnetPayment;
  readonly receipt?: VerifiedTestnetReceipt;
}

export type BulkReceiptParseResult =
  | { ok: true; items: BulkReceiptItem[] }
  | { ok: false; message: string };

function extractReceiptFragment(rawLine: string): string | null {
  const line = rawLine.trim();
  if (line.startsWith("#")) return line;
  if (line.startsWith("/app/receipt#")) return line.slice("/app/receipt".length);
  if (/^https?:\/\//i.test(line)) {
    try {
      const url = new URL(line);
      if (url.username || url.password || url.pathname !== "/app/receipt" || url.search !== "") {
        return null;
      }
      return url.hash || null;
    } catch {
      return null;
    }
  }
  return null;
}

export function parseBulkReceiptInput(rawText: string): BulkReceiptParseResult {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return { ok: false, message: "Paste between 1 and 50 Testnet receipt links, one per line." };
  }
  if (lines.length > MAX_BULK_RECEIPTS) {
    return {
      ok: false,
      message: `Paste at most ${MAX_BULK_RECEIPTS} receipt links at once (found ${lines.length}).`,
    };
  }

  const seenHashes = new Map<string, number>();
  const items: BulkReceiptItem[] = lines.map((input, index) => {
    const lineNumber = index + 1;
    const fragment = extractReceiptFragment(input);
    const parsed = fragment ? parseReceiptFragment(fragment) : null;
    if (!parsed) {
      return {
        lineNumber,
        input,
        status: "invalid_link",
        message: "Not a valid Feyo Testnet receipt link.",
      };
    }

    const hash = parsed.expected.transactionHash.toLowerCase();
    const firstLine = seenHashes.get(hash);
    if (firstLine !== undefined) {
      return {
        lineNumber,
        input,
        status: "duplicate",
        duplicateOfLine: firstLine,
        transactionHash: hash,
        source: parsed.expected.source,
        destination: parsed.expected.destination,
        amount: parsed.amount,
        assetCode: parsed.expected.asset.code,
        assetIssuer: parsed.expected.asset.type === "issued" ? parsed.expected.asset.issuer : undefined,
        message: `Duplicate transaction (same hash as line ${firstLine}).`,
      };
    }
    seenHashes.set(hash, lineNumber);

    return {
      lineNumber,
      input,
      status: "pending",
      transactionHash: hash,
      source: parsed.expected.source,
      destination: parsed.expected.destination,
      amount: parsed.amount,
      assetCode: parsed.expected.asset.code,
      assetIssuer: parsed.expected.asset.type === "issued" ? parsed.expected.asset.issuer : undefined,
      expected: parsed.expected,
      message: "Waiting to check.",
    };
  });

  return { ok: true, items };
}

export interface BulkCheckOptions {
  readonly client?: TestnetHorizonVerificationClient;
  readonly signal?: AbortSignal;
  readonly concurrency?: number;
  readonly timeoutMs?: number;
  readonly baseBackoffMs?: number;
  readonly now?: () => Date;
  readonly verifyImpl?: (
    expected: ExpectedTestnetPayment,
    options: { client?: TestnetHorizonVerificationClient; signal?: AbortSignal; timeoutMs?: number; now?: () => Date },
  ) => Promise<TestnetPaymentVerificationResult>;
  readonly onProgress?: (items: readonly BulkReceiptItem[]) => void;
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function mapOutcome(item: BulkReceiptItem, outcome: TestnetPaymentVerificationResult): BulkReceiptItem {
  if (outcome.status === "verified") {
    const receipt = createVerifiedTestnetReceipt(outcome.evidence);
    if (!receipt) {
      return {
        ...item,
        status: "could_not_check",
        message: "Could not check: verified evidence failed local receipt validation.",
      };
    }
    return {
      ...item,
      status: "verified",
      message: "Checked against Stellar Testnet Horizon.",
      ledger: receipt.ledger,
      ledgerClosedAt: receipt.ledgerClosedAt,
      verifiedAt: receipt.verifiedAt,
      receipt,
    };
  }
  if (outcome.status === "not_found") {
    return { ...item, status: "not_found", message: outcome.message };
  }
  if (outcome.status === "failed") {
    return { ...item, status: "failed", ledger: outcome.ledger, message: outcome.message };
  }
  if (outcome.status === "mismatched") {
    return { ...item, status: "mismatched", ledger: outcome.ledger, message: outcome.message };
  }
  if (outcome.status === "malformed") {
    return { ...item, status: "malformed", message: `Could not check: ${outcome.message}` };
  }
  if (outcome.status === "invalid_request") {
    return { ...item, status: "invalid_link", message: outcome.message };
  }
  const rateLimited = outcome.httpStatus === 429;
  return {
    ...item,
    status: "could_not_check",
    message: rateLimited
      ? "Could not check: Testnet Horizon rate limited requests (HTTP 429)."
      : `Could not check: ${outcome.message}`,
  };
}

/**
 * Checks parsed receipt items with bounded concurrency and shared HTTP 429 backoff.
 * One invalid or failing receipt never stops the remaining items, and AbortSignal cancels cleanly.
 */
export async function checkBulkReceipts(
  initialItems: readonly BulkReceiptItem[],
  options: BulkCheckOptions = {},
): Promise<BulkReceiptItem[]> {
  const results: BulkReceiptItem[] = initialItems.map((item) => ({ ...item }));
  const verifyFn = options.verifyImpl ?? verifyTestnetPaymentWithTimeout;
  const maxConcurrency = Math.min(Math.max(Math.trunc(options.concurrency ?? DEFAULT_BULK_CONCURRENCY), 1), 4);
  const baseBackoffMs = Math.max(1, Math.trunc(options.baseBackoffMs ?? DEFAULT_BACKOFF_MS));

  const queue = results
    .map((item, index) => (item.status === "pending" && item.expected ? index : -1))
    .filter((index) => index >= 0);

  let nextQueuePos = 0;
  let activeBackoffUntil = 0;
  let currentBackoffMs = baseBackoffMs;
  let slowedDown = false;

  const emitProgress = () => {
    options.onProgress?.(results.map((entry) => ({ ...entry })));
  };

  async function waitForRateWindow(): Promise<boolean> {
    while (true) {
      if (options.signal?.aborted) return false;
      const remaining = activeBackoffUntil - Date.now();
      if (remaining <= 0) return true;
      const ok = await waitWithSignal(remaining, options.signal);
      if (!ok) return false;
    }
  }

  async function worker(workerIndex: number): Promise<void> {
    while (!options.signal?.aborted) {
      // After any HTTP 429, drop to serial checking until completed.
      if (slowedDown && workerIndex > 0) return;
      if (!(await waitForRateWindow())) return;
      if (options.signal?.aborted) return;

      const qPos = nextQueuePos;
      if (qPos >= queue.length) return;
      nextQueuePos += 1;
      const itemIndex = queue[qPos];
      const item = results[itemIndex];
      if (!item.expected) continue;

      results[itemIndex] = { ...item, status: "checking", message: "Checking Testnet Horizon…" };
      emitProgress();

      let attempt = 0;
      while (true) {
        if (options.signal?.aborted) {
          results[itemIndex] = { ...item, status: "cancelled", message: "Could not check: cancelled." };
          emitProgress();
          return;
        }
        const outcome = await verifyFn(item.expected, {
          client: options.client,
          signal: options.signal,
          timeoutMs: options.timeoutMs,
          now: options.now,
        });
        if (options.signal?.aborted) {
          results[itemIndex] = { ...item, status: "cancelled", message: "Could not check: cancelled." };
          emitProgress();
          return;
        }
        if (outcome.status === "unavailable" && outcome.httpStatus === 429 && attempt < MAX_429_RETRIES) {
          attempt += 1;
          slowedDown = true;
          const waitMs = Math.min(currentBackoffMs, MAX_BACKOFF_MS);
          currentBackoffMs = Math.min(currentBackoffMs * 2, MAX_BACKOFF_MS);
          activeBackoffUntil = Math.max(activeBackoffUntil, Date.now() + waitMs);
          results[itemIndex] = {
            ...item,
            status: "checking",
            message: `Rate limited (HTTP 429). Slowing down and retrying (${attempt}/${MAX_429_RETRIES})…`,
          };
          emitProgress();
          if (!(await waitForRateWindow())) {
            results[itemIndex] = { ...item, status: "cancelled", message: "Could not check: cancelled." };
            emitProgress();
            return;
          }
          continue;
        }

        if (outcome.status !== "unavailable" || outcome.httpStatus !== 429) {
          currentBackoffMs = baseBackoffMs;
        }
        results[itemIndex] = mapOutcome(item, outcome);
        emitProgress();
        break;
      }
    }
  }

  emitProgress();
  await Promise.all(Array.from({ length: maxConcurrency }, (_, index) => worker(index)));

  if (options.signal?.aborted) {
    for (let i = 0; i < results.length; i += 1) {
      if (results[i].status === "pending" || results[i].status === "checking") {
        results[i] = { ...results[i], status: "cancelled", message: "Could not check: cancelled." };
      }
    }
    emitProgress();
  }

  return results;
}

export function bulkStatusLabel(status: BulkReceiptStatus): string {
  switch (status) {
    case "verified":
      return "Checked match (Horizon)";
    case "duplicate":
      return "Duplicate";
    case "invalid_link":
      return "Invalid link";
    case "not_found":
      return "Not found";
    case "failed":
      return "Failed on ledger";
    case "mismatched":
      return "Mismatched";
    case "malformed":
      return "Could not check (malformed data)";
    case "could_not_check":
      return "Could not check";
    case "cancelled":
      return "Could not check (cancelled)";
    case "checking":
      return "Checking";
    case "pending":
      return "Pending";
  }
}

export function exportBulkReceiptsCsv(items: readonly BulkReceiptItem[]): string {
  const header = [
    "line",
    "status",
    "transaction_hash",
    "amount",
    "asset_code",
    "asset_issuer",
    "source",
    "destination",
    "ledger",
    "ledger_closed_at",
    "checked_at",
    "duplicate_of_line",
    "details",
    "input_link",
  ];
  const rows = items.map((item) => [
    String(item.lineNumber),
    sanitizeCsvCell(bulkStatusLabel(item.status)),
    sanitizeCsvCell(item.transactionHash ?? ""),
    sanitizeCsvCell(item.amount ?? ""),
    sanitizeCsvCell(item.assetCode ?? ""),
    sanitizeCsvCell(item.assetIssuer ?? ""),
    sanitizeCsvCell(item.source ?? ""),
    sanitizeCsvCell(item.destination ?? ""),
    item.ledger !== undefined ? String(item.ledger) : "",
    sanitizeCsvCell(item.ledgerClosedAt ?? ""),
    sanitizeCsvCell(item.verifiedAt ?? ""),
    item.duplicateOfLine !== undefined ? String(item.duplicateOfLine) : "",
    sanitizeCsvCell(item.message),
    sanitizeCsvCell(item.input),
  ]);
  return "\ufeff" + csvText([header, ...rows]);
}
