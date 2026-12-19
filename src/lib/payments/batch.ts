import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { MAX_STROOPS, parsePaymentAmount } from "./money";
import type { PaymentAsset } from "./intent";
import { isValidStellarPublicKey, parseStellarDestination } from "../stellar/address";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../stellar/network";
import { paymentSignerError } from "../stellar/signers";
import { hasOtherTestnetAttempt, paymentBatchAttemptStorageKey } from "../stellar/attempt-keys";
export { paymentBatchAttemptStorageKey } from "../stellar/attempt-keys";
import { assessIssuedAssetPaymentAccounts } from "../stellar/issued-asset-readiness";
import { createTestnetHorizonVerificationClient, verifyTestnetPaymentBatch, type TestnetPaymentBatchVerificationResult } from "../stellar/payment-verification";

export const MAX_BATCH_ROWS = 100;
const MAX_FEE_PER_OPERATION = BigInt(100_000);
const AMOUNT = /^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/;
const INTEGER = /^[1-9]\d*$/;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;

export interface BatchPaymentRow {
  rowNumber: number;
  destination: string;
  amount: string;
  amountStroops: bigint;
  asset: PaymentAsset;
  duplicateOf?: number;
}

export interface BatchRowIssue {
  rowNumber: number;
  field: "recipient" | "amount" | "asset" | "csv";
  message: string;
}

export interface ParsedPaymentBatch {
  rows: BatchPaymentRow[];
  totals: BatchAssetTotal[];
  duplicateRows: number[];
}

export interface BatchAssetTotal {
  asset: PaymentAsset;
  amountStroops: bigint;
  amount: string;
}

export type ParsePaymentBatchResult =
  | { ok: true; batch: ParsedPaymentBatch }
  | { ok: false; issues: BatchRowIssue[] };

interface CsvRecord { fields: string[]; rowNumber: number }

function parseCsvRecords(input: string): { ok: true; records: CsvRecord[] } | { ok: false; issue: BatchRowIssue } {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let afterQuote = false;
  let rowNumber = 1;
  let recordStart = 1;
  const finishField = () => { fields.push(field); field = ""; afterQuote = false; };
  const finishRecord = () => {
    finishField();
    if (!fields.every((value) => value.trim() === "")) records.push({ fields, rowNumber: recordStart });
    fields = [];
    rowNumber += 1;
    recordStart = rowNumber;
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { field += '"'; index += 1; }
        else { quoted = false; afterQuote = true; }
      } else {
        if (char === "\r" && text[index + 1] === "\n") { field += "\n"; index += 1; rowNumber += 1; }
        else { field += char; if (char === "\n" || char === "\r") rowNumber += 1; }
      }
      continue;
    }
    if (afterQuote && char !== "," && char !== "\r" && char !== "\n" && char.trim() !== "") {
      return { ok: false, issue: { rowNumber, field: "csv", message: "Unexpected characters after a closing quote." } };
    }
    if (char === '"') {
      if (field.trim() !== "" || afterQuote) return { ok: false, issue: { rowNumber, field: "csv", message: "A quote may only begin an empty CSV field." } };
      field = "";
      quoted = true;
    } else if (char === ",") finishField();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      finishRecord();
    } else if (!afterQuote) field += char;
  }
  if (quoted) return { ok: false, issue: { rowNumber: recordStart, field: "csv", message: "A quoted CSV field was not closed." } };
  if (fields.length > 0 || field.length > 0 || afterQuote) finishRecord();
  return { ok: true, records };
}

function assetKey(asset: PaymentAsset): string {
  return asset.type === "native" ? "native:XLM" : `issued:${asset.code}:${asset.issuer}`;
}

function formatStroops(value: bigint): string {
  const whole = value / BigInt(10_000_000);
  const fraction = (value % BigInt(10_000_000)).toString().padStart(7, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function parseAsset(value: string): PaymentAsset | null {
  if (value === "XLM") return { type: "native", code: "XLM" };
  const colon = value.indexOf(":");
  if (colon < 1 || colon !== value.lastIndexOf(":") || colon === value.length - 1) return null;
  const code = value.slice(0, colon);
  const issuer = value.slice(colon + 1);
  if (!ASSET_CODE.test(code) || code.toUpperCase() === "XLM" || !isValidStellarPublicKey(issuer)) return null;
  return { type: "issued", code, issuer };
}

/** Parse strict CSV with exactly `recipient,amount,asset` columns. Assets are XLM or CODE:G_ISSUER. */
export function parsePaymentBatchCsv(csv: unknown): ParsePaymentBatchResult {
  if (typeof csv !== "string") return { ok: false, issues: [{ rowNumber: 1, field: "csv", message: "CSV input must be text." }] };
  if (new TextEncoder().encode(csv).byteLength > 1_000_000) return { ok: false, issues: [{ rowNumber: 1, field: "csv", message: "CSV must be no larger than 1 MB." }] };
  const parsed = parseCsvRecords(csv);
  if (!parsed.ok) return { ok: false, issues: [parsed.issue] };
  const [header, ...records] = parsed.records;
  if (!header) return { ok: false, issues: [{ rowNumber: 1, field: "csv", message: "CSV must include a header and at least one payment row." }] };
  const headers = header.fields.map((value) => value.trim().toLowerCase());
  if (headers.length !== 3 || new Set(headers).size !== 3 || !["recipient", "amount", "asset"].every((key) => headers.includes(key))) {
    return { ok: false, issues: [{ rowNumber: header.rowNumber, field: "csv", message: "Header must contain recipient, amount and asset exactly once." }] };
  }
  if (records.length === 0) return { ok: false, issues: [{ rowNumber: header.rowNumber + 1, field: "csv", message: "CSV has no payment rows." }] };
  if (records.length > MAX_BATCH_ROWS) return { ok: false, issues: [{ rowNumber: records[MAX_BATCH_ROWS].rowNumber, field: "csv", message: `A transaction supports at most ${MAX_BATCH_ROWS} payment rows. Split the file before review; no rows were accepted.` }] };

  const indexes = { recipient: headers.indexOf("recipient"), amount: headers.indexOf("amount"), asset: headers.indexOf("asset") };
  const issues: BatchRowIssue[] = [];
  const rows: BatchPaymentRow[] = [];
  const seen = new Map<string, number>();
  for (const record of records) {
    if (record.fields.length !== 3) {
      issues.push({ rowNumber: record.rowNumber, field: "csv", message: `Expected 3 columns, found ${record.fields.length}.` });
      continue;
    }
    const destinationText = record.fields[indexes.recipient].trim();
    const amountText = record.fields[indexes.amount].trim();
    const assetText = record.fields[indexes.asset].trim();
    const destination = parseStellarDestination(destinationText);
    if (!destination) issues.push({ rowNumber: record.rowNumber, field: "recipient", message: "Recipient must be a valid Stellar G... or muxed M... payment address." });
    const amount = parsePaymentAmount(amountText);
    if (!amount.ok || amount.value.minorUnits <= BigInt(0)) issues.push({ rowNumber: record.rowNumber, field: "amount", message: amount.ok ? "Amount must be greater than zero." : amount.error.message });
    const asset = parseAsset(assetText);
    if (!asset) issues.push({ rowNumber: record.rowNumber, field: "asset", message: "Asset must be XLM or an exact CODE:G_ISSUER value." });
    if (destination && amount.ok && amount.value.minorUnits > BigInt(0) && asset) {
      const addressKey = destination.address;
      const duplicateOf = seen.get(addressKey);
      if (duplicateOf === undefined) seen.set(addressKey, record.rowNumber);
      rows.push({ rowNumber: record.rowNumber, destination: destination.address, amount: amount.value.value, amountStroops: amount.value.minorUnits, asset, ...(duplicateOf === undefined ? {} : { duplicateOf }) });
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  const totalsByAsset = new Map<string, BatchAssetTotal>();
  for (const row of rows) {
    const key = assetKey(row.asset);
    const previous = totalsByAsset.get(key);
    const amountStroops = (previous?.amountStroops ?? BigInt(0)) + row.amountStroops;
    if (amountStroops > BigInt("9223372036854775807")) {
      issues.push({ rowNumber: row.rowNumber, field: "amount", message: "Combined total for this asset exceeds Stellar's int64 transaction limit." });
    } else totalsByAsset.set(key, { asset: row.asset, amountStroops, amount: formatStroops(amountStroops) });
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, batch: { rows, totals: [...totalsByAsset.values()], duplicateRows: rows.filter((row) => row.duplicateOf !== undefined).map((row) => row.rowNumber) } };
}

export interface BatchPreviewOptions { fetchImpl?: typeof fetch; now?: () => Date; signal?: AbortSignal; validitySeconds?: number; timeoutMs?: number }
export interface UnsignedTestnetBatchPreview {
  source: string;
  rows: BatchPaymentRow[];
  totals: BatchAssetTotal[];
  feeStroops: string;
  totalFeeStroops: string;
  sourceAccountSequence: string;
  sequence: string;
  minTime: string;
  maxTime: string;
  unsignedXdr: string;
  signed: false;
  submitted: false;
}
export interface ReviewedUnsignedTestnetPaymentBatch { preview: UnsignedTestnetBatchPreview; reviewedAt: string }
const trustedBatchReviews = new WeakMap<object, string>();
function batchReviewFingerprint(review: ReviewedUnsignedTestnetPaymentBatch): string { return JSON.stringify(review, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value); }
export function isReviewedUnsignedTestnetPaymentBatch(value: unknown): value is ReviewedUnsignedTestnetPaymentBatch {
  try { return typeof value === "object" && value !== null && trustedBatchReviews.get(value) === batchReviewFingerprint(value as ReviewedUnsignedTestnetPaymentBatch); }
  catch { return false; }
}
function totalsMatchRows(rows: BatchPaymentRow[], totals: BatchAssetTotal[]): boolean {
  const expected = new Map<string, { asset: PaymentAsset; amount: bigint }>();
  for (const row of rows) {
    const key = assetKey(row.asset);
    const previous = expected.get(key);
    expected.set(key, { asset: row.asset, amount: (previous?.amount ?? BigInt(0)) + row.amountStroops });
  }
  return expected.size === totals.length && new Set(totals.map((total) => assetKey(total.asset))).size === totals.length && totals.every((total) => {
    const wanted = expected.get(assetKey(total.asset));
    return !!wanted && wanted.amount === total.amountStroops && total.amount === formatStroops(total.amountStroops) && sameAsset(total.asset, wanted.asset);
  });
}
export function confirmUnsignedTestnetPaymentBatchReview(preview: UnsignedTestnetBatchPreview, input: { acknowledged: boolean; now?: () => Date }): { ok: true; review: ReviewedUnsignedTestnetPaymentBatch } | { ok: false; message: string } {
  if (input.acknowledged !== true) return { ok: false, message: "Review every decoded row and confirm before continuing." };
  try {
    const decoded = decodeUnsignedTestnetPaymentBatchXdr(preview?.unsignedXdr);
    if (!validPreview(preview) || !decoded.ok || decoded.value.source !== preview.source || decoded.value.sequence !== preview.sequence || decoded.value.feeStroops !== preview.totalFeeStroops || decoded.value.minTime !== preview.minTime || decoded.value.maxTime !== preview.maxTime || decoded.value.rows.length !== preview.rows.length || decoded.value.rows.some((row, index) => !sameRow(row, preview.rows[index])) || !/^(?:0|[1-9]\d{0,18})$/.test(preview.sourceAccountSequence) || BigInt(preview.sourceAccountSequence) + BigInt(1) !== BigInt(preview.sequence) || !INTEGER.test(preview.feeStroops) || BigInt(preview.feeStroops) * BigInt(preview.rows.length) !== BigInt(preview.totalFeeStroops) || !totalsMatchRows(preview.rows, preview.totals)) return { ok: false, message: "The displayed rows or totals no longer match the unsigned transaction. Rebuild the batch." };
    const reviewedAt = (input.now ?? (() => new Date()))();
    if (Number(reviewedAt.getTime()) / 1000 >= Number(preview.maxTime)) return { ok: false, message: "The batch preview expired. Build a fresh batch." };
    const review = Object.freeze({ preview, reviewedAt: reviewedAt.toISOString() });
    trustedBatchReviews.set(review, batchReviewFingerprint(review));
    return { ok: true, review };
  } catch { return { ok: false, message: "The batch review could not be validated. Rebuild it before signing." }; }
}

export type BuildPaymentBatchResult = { ok: true; preview: UnsignedTestnetBatchPreview } | { ok: false; issues: BatchRowIssue[]; message: string };

function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function amountUnits(value: unknown): bigint | null {
  if (typeof value !== "string" || !AMOUNT.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const units = BigInt(whole) * BigInt(10_000_000) + BigInt(fraction.padEnd(7, "0"));
  return units <= MAX_STROOPS ? units : null;
}
function balanceEntry(account: Record<string, unknown>, asset: PaymentAsset): Record<string, unknown> | null {
  if (!Array.isArray(account.balances)) return null;
  const matches = account.balances.filter((item) => record(item) && (asset.type === "native"
    ? item.asset_type === "native"
    : item.asset_type === (asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12") && item.asset_code === asset.code && item.asset_issuer === asset.issuer));
  return matches.length === 1 && record(matches[0]) ? matches[0] : null;
}
function getBalance(account: Record<string, unknown>, asset: PaymentAsset): bigint | null {
  const entry = balanceEntry(account, asset);
  return entry ? amountUnits(entry.balance) : null;
}
function getAvailableIssuedBalance(account: Record<string, unknown>, asset: Extract<PaymentAsset, { type: "issued" }>): bigint | null {
  const entry = balanceEntry(account, asset);
  if (!entry) return null;
  const balance = amountUnits(entry.balance);
  const liabilities = entry.selling_liabilities === undefined ? BigInt(0) : amountUnits(entry.selling_liabilities);
  return balance === null || liabilities === null || liabilities > balance ? null : balance - liabilities;
}

/** Reads every recipient and source balance, then builds and independently decodes one unsigned Testnet transaction. */
async function buildBatch(source: unknown, csv: unknown, options: BatchPreviewOptions): Promise<BuildPaymentBatchResult> {
  const parsed = parsePaymentBatchCsv(csv);
  if (!parsed.ok) return { ok: false, issues: parsed.issues, message: "The entire batch was refused; correct every row before continuing." };
  if (!isValidStellarPublicKey(source)) return { ok: false, issues: [], message: "Connect a valid Stellar Testnet source account. No request was made." };
  if (!Number.isSafeInteger(options.validitySeconds ?? 300) || (options.validitySeconds ?? 300) < 60 || (options.validitySeconds ?? 300) > 900) return { ok: false, issues: [], message: "Validity must be between 60 and 900 seconds." };
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") return { ok: false, issues: [], message: "No fetch implementation is available." };
  if (options.signal?.aborted) return { ok: false, issues: [], message: "Batch build cancelled." };
  const rows = parsed.batch.rows;
  const selfPayments = rows.filter((row) => parseStellarDestination(row.destination)?.baseAddress === source);
  if (selfPayments.length > 0) return { ok: false, issues: selfPayments.map((row) => ({ rowNumber: row.rowNumber, field: "recipient", message: "Payer and recipient resolve to the same Stellar account." })), message: "The entire batch was refused; self-payments are not supported." };
  const uniqueAccounts = new Map<string, string>();
  for (const row of rows) uniqueAccounts.set(parseStellarDestination(row.destination)!.baseAddress, row.destination);
  const urls = [source, ...uniqueAccounts.keys()].map((address) => `${STELLAR_TESTNET_HORIZON_URL}/accounts/${encodeURIComponent(address)}`);
  urls.push(`${STELLAR_TESTNET_HORIZON_URL}/fee_stats`, `${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`);
  const responses = await Promise.all(urls.map(async (url) => {
    try { return await fetchImpl(url, { method: "GET", headers: { Accept: "application/json" }, signal: options.signal, redirect: "error", credentials: "omit", cache: "no-store" }); }
    catch { return null; }
  }));
  const sourceResponse = responses[0];
  const feeResponse = responses[responses.length - 2];
  const ledgerResponse = responses[responses.length - 1];
  if (!sourceResponse?.ok || !feeResponse?.ok || !ledgerResponse?.ok) return { ok: false, issues: [], message: "Testnet Horizon source account or fee data is unavailable. No batch was built." };
  const issues: BatchRowIssue[] = [];
  const destinationBodies = new Map<string, unknown>();
  for (const [index, address] of [...uniqueAccounts.keys()].entries()) {
    const response = responses[index + 1];
    if (!response?.ok) {
      for (const row of rows.filter((entry) => parseStellarDestination(entry.destination)?.baseAddress === address)) {
        issues.push({ rowNumber: row.rowNumber, field: "recipient", message: response?.status === 404 ? "Recipient account does not exist on Testnet." : `Recipient account lookup failed${response ? ` (HTTP ${response.status})` : " (network error)"}.` });
      }
      continue;
    }
    try { destinationBodies.set(address, await response.json()); }
    catch {
      for (const row of rows.filter((entry) => parseStellarDestination(entry.destination)?.baseAddress === address)) issues.push({ rowNumber: row.rowNumber, field: "recipient", message: "Recipient account response was malformed." });
    }
  }
  if (issues.length > 0) return { ok: false, issues, message: "The entire batch was refused; one or more recipients could not be checked." };
  let sourceAccount: unknown;
  let feeBody: unknown;
  let ledgerBody: unknown;
  try { [sourceAccount, feeBody, ledgerBody] = await Promise.all([sourceResponse.json(), feeResponse.json(), ledgerResponse.json()]); }
  catch { return { ok: false, issues: [], message: "Testnet Horizon returned malformed source or fee JSON. No batch was built." }; }
  if (!record(sourceAccount) || sourceAccount.account_id !== source || typeof sourceAccount.sequence !== "string" || !/^(?:0|[1-9]\d{0,18})$/.test(sourceAccount.sequence) || BigInt(sourceAccount.sequence) >= BigInt("9223372036854775807") || !Array.isArray(sourceAccount.balances)) return { ok: false, issues: [], message: "Source account response was malformed or its sequence was exhausted. No batch was built." };
  const signerError = paymentSignerError(sourceAccount, source);
  if (signerError) return { ok: false, issues: [], message: signerError };
  const counters = [sourceAccount.subentry_count, sourceAccount.num_sponsoring, sourceAccount.num_sponsored];
  const ledger = record(ledgerBody) && record(ledgerBody._embedded) && Array.isArray(ledgerBody._embedded.records) ? ledgerBody._embedded.records[0] : null;
  const reserveValue = record(ledger) ? ledger.base_reserve_in_stroops : null;
  if (!counters.every(value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff) ||
      !((typeof reserveValue === "number" && Number.isSafeInteger(reserveValue)) || (typeof reserveValue === "string" && /^[1-9]\d{0,9}$/.test(reserveValue))) ||
      BigInt(reserveValue) <= BigInt(0) || BigInt(reserveValue) > BigInt(0xffff_ffff)) return { ok: false, issues: [], message: "Source reserve/sponsorship or ledger evidence is malformed." };
  const reserveEntries = BigInt(2) + BigInt(counters[0] as number) + BigInt(counters[1] as number) - BigInt(counters[2] as number);
  if (reserveEntries < BigInt(0)) return { ok: false, issues: [], message: "Source reserve evidence is malformed." };
  if (!record(feeBody) || typeof feeBody.last_ledger_base_fee !== "string" || !INTEGER.test(feeBody.last_ledger_base_fee) || !record(feeBody.fee_charged) || typeof feeBody.fee_charged.p70 !== "string" || !INTEGER.test(feeBody.fee_charged.p70)) return { ok: false, issues: [], message: "Fee statistics were malformed. No batch was built." };
  const fee = [BigInt(feeBody.last_ledger_base_fee), BigInt(feeBody.fee_charged.p70), BigInt(100)].reduce((a, b) => a > b ? a : b);
  if (fee > MAX_FEE_PER_OPERATION) return { ok: false, issues: [], message: "Per-operation fee exceeds the safe fee ceiling. No batch was built." };
  const totalFee = fee * BigInt(rows.length);
  const accountIndex = destinationBodies;
  for (const row of rows) {
    const destination = parseStellarDestination(row.destination)!;
    const account = accountIndex.get(destination.baseAddress);
    if (!record(account) || account.account_id !== destination.baseAddress || !Array.isArray(account.balances)) {
      issues.push({ rowNumber: row.rowNumber, field: "recipient", message: "Recipient account is missing or its Horizon response is malformed." });
      continue;
    }
    if ((account.data !== undefined && !record(account.data)) || (record(account.data) && account.data["config.memo_required"] !== undefined && typeof account.data["config.memo_required"] !== "string")) {
      issues.push({ rowNumber: row.rowNumber, field: "recipient", message: "Recipient memo policy is malformed." });
    } else if (record(account.data) && account.data["config.memo_required"] === "MQ==") {
      issues.push({ rowNumber: row.rowNumber, field: "recipient", message: "Recipient requires a memo; this batch supports no memos." });
    }
  }
  const issuedGroups = new Map<string, { destination: string; asset: Extract<PaymentAsset, { type: "issued" }>; amount: bigint; row: number }>();
  for (const row of rows) {
    if (row.asset.type !== "issued") continue;
    const destination = parseStellarDestination(row.destination)!.baseAddress;
    const key = `${destination}|${assetKey(row.asset)}`;
    const existing = issuedGroups.get(key);
    issuedGroups.set(key, { destination, asset: row.asset, amount: (existing?.amount ?? BigInt(0)) + row.amountStroops, row: existing?.row ?? row.rowNumber });
  }
  for (const group of issuedGroups.values()) {
    const destinationBody = accountIndex.get(group.destination);
    const readiness = assessIssuedAssetPaymentAccounts(sourceAccount, destinationBody, source, group.destination, group.asset, group.amount.toString(), fee.toString());
    if (!readiness.ok) issues.push({ rowNumber: group.row, field: "asset", message: readiness.message });
  }
  const totals = parsed.batch.totals;
  const nativeTotal = totals.find((total) => total.asset.type === "native")?.amountStroops ?? BigInt(0);
  const sourceNative = getBalance(sourceAccount, { type: "native", code: "XLM" });
  const nativeEntry = balanceEntry(sourceAccount, { type: "native", code: "XLM" });
  const nativeSelling = nativeEntry ? amountUnits(nativeEntry.selling_liabilities) : null;
  if (sourceNative === null || nativeSelling === null || sourceNative - nativeSelling - BigInt(reserveValue) * reserveEntries < nativeTotal + totalFee) issues.push({ rowNumber: rows.find((row) => row.asset.type === "native")?.rowNumber ?? rows[0].rowNumber, field: "amount", message: "Combined XLM payouts and fees exceed available XLM after selling liabilities and minimum reserve." });
  for (const total of totals) {
    if (total.asset.type === "issued") {
      const available = getAvailableIssuedBalance(sourceAccount, total.asset);
      if (available === null || available < total.amountStroops) {
        const first = rows.find((row) => row.asset.type === "issued" && total.asset.type === "issued" && row.asset.code === total.asset.code && row.asset.issuer === total.asset.issuer);
        issues.push({ rowNumber: first?.rowNumber ?? 2, field: "amount", message: `Combined ${total.asset.code} payouts exceed the payer's balance from the exact issuer.` });
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues, message: "The entire batch was refused; recipient readiness or combined balances did not pass." };

  const now = options.now ?? (() => new Date());
  const minTime = Math.floor(now().getTime() / 1000);
  const maxTime = minTime + (options.validitySeconds ?? 300);
  try {
    const builder = new TransactionBuilder(new Account(source, sourceAccount.sequence), { fee: fee.toString(), networkPassphrase: STELLAR_TESTNET_PASSPHRASE, timebounds: { minTime, maxTime } });
    for (const row of rows) builder.addOperation(Operation.payment({ destination: row.destination, amount: row.amount, asset: row.asset.type === "native" ? Asset.native() : new Asset(row.asset.code, row.asset.issuer) }));
    const unsignedXdr = builder.build().toXDR();
    const decoded = decodeUnsignedTestnetPaymentBatchXdr(unsignedXdr);
    if (!decoded.ok || decoded.value.source !== source || decoded.value.sequence !== (BigInt(sourceAccount.sequence) + BigInt(1)).toString() || decoded.value.feeStroops !== totalFee.toString() || decoded.value.rows.length !== rows.length || decoded.value.rows.some((actual, index) => !sameRow(actual, rows[index]))) return { ok: false, issues: [], message: "Decoded transaction did not exactly match every reviewed CSV row. No preview was returned." };
    return { ok: true, preview: { source, rows, totals, feeStroops: fee.toString(), totalFeeStroops: totalFee.toString(), sourceAccountSequence: sourceAccount.sequence, sequence: decoded.value.sequence, minTime: String(minTime), maxTime: String(maxTime), unsignedXdr, signed: false, submitted: false } };
  } catch (error) {
    return { ok: false, issues: [], message: `Batch transaction could not be built: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** One deadline covers fetch, body parsing and all recipient reads, including abort-ignoring transports. */
async function bounded<T>(options: { signal?: AbortSignal; timeoutMs?: number }, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000 || options.signal?.aborted) throw Error("Cancelled or invalid deadline");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      cancel = () => { controller.abort(); reject(Error("Cancelled or timed out")); };
      timer = setTimeout(cancel, timeoutMs);
      options.signal?.addEventListener("abort", cancel, { once: true });
      if (options.signal?.aborted) cancel();
    });
    return await Promise.race([deadline, Promise.resolve().then(() => work(controller.signal))]);
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel) options.signal?.removeEventListener("abort", cancel);
    controller.abort();
  }
}
export async function buildUnsignedTestnetPaymentBatch(source: unknown, csv: unknown, options: BatchPreviewOptions = {}): Promise<BuildPaymentBatchResult> {
  try { return await bounded(options, signal => buildBatch(source, csv, { ...options, signal })); }
  catch { return { ok: false, issues: [], message: "Batch reads were cancelled, unavailable or timed out. Nothing was signed or submitted." }; }
}

function sameAsset(a: PaymentAsset, b: PaymentAsset): boolean { return a.type === b.type && a.code === b.code && (a.type === "native" || (b.type === "issued" && a.issuer === b.issuer)); }
function sameRow(a: BatchPaymentRow, b: BatchPaymentRow): boolean { return a.destination === b.destination && a.amountStroops === b.amountStroops && sameAsset(a.asset, b.asset); }

function validPreview(preview: UnsignedTestnetBatchPreview): boolean {
  try {
    const decoded = decodeUnsignedTestnetPaymentBatchXdr(preview.unsignedXdr);
    if (!decoded.ok || preview.signed !== false || preview.submitted !== false || !isValidStellarPublicKey(preview.source) ||
        decoded.value.source !== preview.source || decoded.value.sequence !== preview.sequence ||
        decoded.value.feeStroops !== preview.totalFeeStroops || decoded.value.minTime !== preview.minTime || decoded.value.maxTime !== preview.maxTime ||
        !/^(?:0|[1-9]\d{0,18})$/.test(preview.sourceAccountSequence) || BigInt(preview.sourceAccountSequence) + BigInt(1) !== BigInt(preview.sequence) ||
        !INTEGER.test(preview.feeStroops) || BigInt(preview.feeStroops) > MAX_FEE_PER_OPERATION ||
        BigInt(preview.feeStroops) * BigInt(preview.rows.length) !== BigInt(preview.totalFeeStroops) ||
        BigInt(preview.maxTime) - BigInt(preview.minTime) < BigInt(60) || BigInt(preview.maxTime) - BigInt(preview.minTime) > BigInt(900) ||
        decoded.value.rows.length !== preview.rows.length || !totalsMatchRows(preview.rows, preview.totals)) return false;
    const seen = new Map<string, number>();
    let lastRow = 1;
    return preview.rows.every((row, index) => {
      const amount = parsePaymentAmount(row.amount);
      const duplicateOf = seen.get(row.destination);
      if (!amount.ok || amount.value.value !== row.amount || amount.value.minorUnits !== row.amountStroops ||
          !Number.isSafeInteger(row.rowNumber) || row.rowNumber <= lastRow || row.rowNumber > 1_000_000 ||
          row.duplicateOf !== duplicateOf || !sameRow(decoded.value.rows[index], row)) return false;
      if (duplicateOf === undefined) seen.set(row.destination, row.rowNumber);
      lastRow = row.rowNumber;
      return true;
    });
  } catch { return false; }
}

export function validateSignedTestnetPaymentBatch(preview: UnsignedTestnetBatchPreview, signedXdr: unknown): boolean {
  try {
    if (!validPreview(preview) || typeof signedXdr !== "string" || signedXdr.length > 100_000) return false;
    const unsigned = TransactionBuilder.fromXDR(preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
    const signed = TransactionBuilder.fromXDR(signedXdr as string, STELLAR_TESTNET_PASSPHRASE);
    if (!(unsigned instanceof Transaction) || !(signed instanceof Transaction) || unsigned.signatures.length !== 0 || signed.signatures.length !== 1 ||
      Array.from(unsigned.hash()).join(",") !== Array.from(signed.hash()).join(",") || signed.source !== preview.source || signed.sequence !== preview.sequence ||
      signed.fee !== preview.totalFeeStroops || signed.memo.type !== "none" || !signed.timeBounds || signed.timeBounds.minTime !== preview.minTime || signed.timeBounds.maxTime !== preview.maxTime ||
      signed.operations.length !== preview.rows.length || !Keypair.fromPublicKey(preview.source).verify(signed.hash(), signed.signatures[0].signature) ||
      !Keypair.fromPublicKey(preview.source).signatureHint().every((byte, i) => byte === signed.signatures[0].hint.toBytes()[i])) return false;
    for (const [index, operation] of signed.operations.entries()) {
      const expected = preview.rows[index];
      if (!expected || operation.type !== "payment" || operation.source !== undefined || operation.destination !== expected.destination) return false;
      const amount = parsePaymentAmount(operation.amount);
      if (!amount.ok || amount.value.minorUnits !== expected.amountStroops) return false;
      const asset: PaymentAsset = operation.asset.isNative() ? { type: "native", code: "XLM" } : { type: "issued", code: operation.asset.getCode(), issuer: operation.asset.getIssuer() ?? "" };
      if (!sameAsset(asset, expected.asset)) return false;
    }
    return true;
  } catch { return false; }
}

export interface StoredTestnetPaymentBatchAttempt {
  version: 4;
  attemptId: string;
  source: string;
  transactionHash: string;
  createdAt: string;
  broadcastRequested: boolean;
  preview: UnsignedTestnetBatchPreview;
  signedXdr: string;
}
export type BatchAttemptLookup = { status: "empty" } | { status: "stored"; attempt: StoredTestnetPaymentBatchAttempt } | { status: "invalid"; message: string };
function transactionHash(transaction: Transaction): string { return Array.from(transaction.hash(), (byte) => byte.toString(16).padStart(2, "0")).join(""); }
function revivePreview(value: unknown): UnsignedTestnetBatchPreview | null {
  if (!record(value) || typeof value.source !== "string" || typeof value.unsignedXdr !== "string" || !Array.isArray(value.rows) || !Array.isArray(value.totals)) return null;
  try {
    const rows = value.rows.map((row) => {
      if (!record(row) || typeof row.amountStroops !== "string") throw new Error("row");
      return { ...row, amountStroops: BigInt(row.amountStroops) } as BatchPaymentRow;
    });
    const totals = value.totals.map((total) => {
      if (!record(total) || typeof total.amountStroops !== "string") throw new Error("total");
      return { ...total, amountStroops: BigInt(total.amountStroops) } as BatchAssetTotal;
    });
    return { ...value, rows, totals } as unknown as UnsignedTestnetBatchPreview;
  } catch { return null; }
}
export function readTestnetPaymentBatchAttempt(storage: Pick<Storage, "getItem">, source: string): BatchAttemptLookup {
  let raw: string | null;
  try { raw = storage.getItem(paymentBatchAttemptStorageKey(source)); } catch { return { status: "invalid", message: "Browser storage is unavailable; do not create another batch." }; }
  if (raw === null) return { status: "empty" };
  try {
    if (raw.length > 200_000) throw new Error("oversized");
    const value = JSON.parse(raw) as Record<string, unknown>;
    const preview = revivePreview(value.preview);
    const tx = typeof value.signedXdr === "string" ? TransactionBuilder.fromXDR(value.signedXdr, STELLAR_TESTNET_PASSPHRASE) : null;
    if (value.version !== 4 || value.source !== source || !preview || preview.source !== source || !(tx instanceof Transaction) || tx.source !== source || value.transactionHash !== transactionHash(tx) || !validateSignedTestnetPaymentBatch(preview, value.signedXdr) || typeof value.attemptId !== "string" || typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt)) || typeof value.broadcastRequested !== "boolean") throw new Error("invalid");
    return { status: "stored", attempt: { version: 4, attemptId: value.attemptId, source, transactionHash: value.transactionHash as string, createdAt: value.createdAt, broadcastRequested: value.broadcastRequested, preview, signedXdr: value.signedXdr as string } };
  } catch { return { status: "invalid", message: "A stored batch attempt failed validation. Investigate it before creating another batch." }; }
}
export type BatchLock = <T>(name: string, work: () => Promise<T>) => Promise<T>;
type BatchStorage = Pick<Storage, "getItem" | "setItem">;
interface BatchReadOptions { fetchImpl?: typeof fetch; signal?: AbortSignal; now?: () => Date; timeoutMs?: number; withLock?: BatchLock }
const serializeAttempt = (attempt: StoredTestnetPaymentBatchAttempt) => JSON.stringify(attempt, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value);
async function withAccountLock<T>(source: string, withLock: BatchLock | undefined, fallback: T, work: () => Promise<T>): Promise<T> {
  try {
    if (!isValidStellarPublicKey(source)) return fallback;
    const name = `feyo:testnet:submit:${source}`;
    if (withLock) return await withLock(name, work);
    if (typeof navigator === "undefined" || !navigator.locks?.request) return fallback;
    return await navigator.locks.request(name, { mode: "exclusive" }, work) as T;
  } catch { return fallback; }
}
export async function persistSignedTestnetPaymentBatchAttempt(review: ReviewedUnsignedTestnetPaymentBatch, signedXdr: string,
  options: { storage: BatchStorage; now?: () => Date; withLock?: BatchLock; signal?: AbortSignal }): Promise<{ ok: true; attempt: StoredTestnetPaymentBatchAttempt } | { ok: false; message: string }> {
  const blocked = { ok: false as const, message: "Resolve existing attempts, enable browser locking/storage and review an unchanged unexpired batch before signing again." };
  if (!isReviewedUnsignedTestnetPaymentBatch(review) || !validateSignedTestnetPaymentBatch(review.preview, signedXdr)) return blocked;
  const preview = review.preview;
  return withAccountLock(preview.source, options.withLock, blocked as { ok: true; attempt: StoredTestnetPaymentBatchAttempt } | typeof blocked, async () => {
    if (options.signal?.aborted || !isReviewedUnsignedTestnetPaymentBatch(review) || hasOtherTestnetAttempt(options.storage, preview.source, paymentBatchAttemptStorageKey(preview.source)) ||
        readTestnetPaymentBatchAttempt(options.storage, preview.source).status !== "empty" ||
        (options.now ?? (() => new Date()))().getTime() >= Number(preview.maxTime) * 1000) return blocked;
    const tx = TransactionBuilder.fromXDR(signedXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(tx instanceof Transaction)) return blocked;
    const attempt: StoredTestnetPaymentBatchAttempt = { version: 4, attemptId: crypto.randomUUID(), source: preview.source,
      transactionHash: transactionHash(tx), createdAt: (options.now ?? (() => new Date()))().toISOString(), broadcastRequested: false, preview, signedXdr };
    const raw = serializeAttempt(attempt);
    options.storage.setItem(paymentBatchAttemptStorageKey(preview.source), raw);
    const saved = readTestnetPaymentBatchAttempt(options.storage, preview.source);
    return options.storage.getItem(paymentBatchAttemptStorageKey(preview.source)) === raw && saved.status === "stored"
      ? { ok: true as const, attempt: saved.attempt } : blocked;
  });
}

export type SubmitPaymentBatchResult =
  | { status: "verified"; verification: Extract<TestnetPaymentBatchVerificationResult, { status: "verified" }> }
  | { status: "failed" | "mismatched"; verification: TestnetPaymentBatchVerificationResult }
  | { status: "expired"; transactionHash: string; message: string }
  | { status: "pending"; verification: TestnetPaymentBatchVerificationResult }
  | { status: "blocked"; message: string };
const resolutions = new WeakMap<object, { source: string; attemptId: string; hash: string; status: string }>();
function resolved(attempt: StoredTestnetPaymentBatchAttempt, result: SubmitPaymentBatchResult): SubmitPaymentBatchResult {
  if (result.status === "verified" || result.status === "failed" || result.status === "expired") {
    resolutions.set(result, { source: attempt.source, attemptId: attempt.attemptId, hash: attempt.transactionHash, status: result.status });
    Object.freeze(result);
  }
  return result;
}
export async function clearResolvedTestnetPaymentBatchAttempt(storage: Pick<Storage, "getItem" | "removeItem">, source: string, outcome: unknown,
  options: { withLock?: BatchLock } = {}): Promise<boolean> {
  if (!outcome || typeof outcome !== "object") return false;
  const proof = resolutions.get(outcome);
  if (!proof || proof.source !== source) return false;
  return withAccountLock(source, options.withLock, false, async () => {
    const current = readTestnetPaymentBatchAttempt(storage, source);
    if (current.status !== "stored" || current.attempt.attemptId !== proof.attemptId || current.attempt.transactionHash !== proof.hash ||
        (outcome as SubmitPaymentBatchResult).status !== proof.status) return false;
    storage.removeItem(paymentBatchAttemptStorageKey(source));
    return storage.getItem(paymentBatchAttemptStorageKey(source)) === null;
  });
}
interface ResolveBatchOptions extends BatchReadOptions { storage: BatchStorage; source: string }
interface SubmitBatchOptions extends ResolveBatchOptions { confirmWallet: (source: string) => Promise<boolean> }
async function verifyBatch(attempt: StoredTestnetPaymentBatchAttempt, options: BatchReadOptions): Promise<TestnetPaymentBatchVerificationResult> {
  try {
    return await bounded(options, signal => verifyTestnetPaymentBatch({ network: "testnet", transactionHash: attempt.transactionHash,
      source: attempt.source, rows: attempt.preview.rows.map(row => ({ destination: row.destination, amountStroops: row.amountStroops, asset: row.asset })) },
    { client: createTestnetHorizonVerificationClient({ fetchImpl: options.fetchImpl }), signal, now: options.now }));
  } catch { return { status: "unavailable", transactionHash: attempt.transactionHash, message: "Ledger lookup cancelled, unavailable or timed out; preserve the signed attempt." }; }
}
async function classifyBatch(attempt: StoredTestnetPaymentBatchAttempt, verification: TestnetPaymentBatchVerificationResult, options: BatchReadOptions): Promise<SubmitPaymentBatchResult> {
  if (verification.status === "verified") return resolved(attempt, { status: "verified", verification });
  if (verification.status === "failed") return resolved(attempt, { status: "failed", verification });
  if (verification.status === "mismatched") return { status: "mismatched", verification };
  if (verification.status === "not_found" && (options.now ?? (() => new Date()))().getTime() > Number(attempt.preview.maxTime) * 1000) {
    try {
      const laterLedger = await bounded(options, async signal => {
        const response = await (options.fetchImpl ?? fetch)(`${STELLAR_TESTNET_HORIZON_URL}/ledgers?order=desc&limit=1`,
          { method: "GET", redirect: "error", credentials: "omit", cache: "no-store", signal });
        if (!response.ok) return false;
        const data: unknown = await response.json();
        const row = record(data) && record(data._embedded) && Array.isArray(data._embedded.records) ? data._embedded.records[0] : null;
        const closed = record(row) && typeof row.closed_at === "string" ? Date.parse(row.closed_at) : NaN;
        return record(row) && Number.isSafeInteger(row.sequence) && Number(row.sequence) > 0 && Number.isFinite(closed) && closed > Number(attempt.preview.maxTime) * 1000;
      });
      if (laterLedger) {
        const second = await verifyBatch(attempt, options);
        if (second.status === "not_found") return resolved(attempt, { status: "expired", transactionHash: attempt.transactionHash, message: "A later ledger closed after expiry and two exact-hash lookups confirm absence." });
        if (second.status === "verified") return resolved(attempt, { status: "verified", verification: second });
        if (second.status === "failed") return resolved(attempt, { status: "failed", verification: second });
        if (second.status === "mismatched") return { status: "mismatched", verification: second };
      }
    } catch { /* Absence without a valid later ledger remains uncertain. */ }
  }
  if (verification.status === "invalid_request") return { status: "blocked", message: verification.message };
  return { status: "pending", verification };
}
async function resolveBatch(options: ResolveBatchOptions, submit?: SubmitBatchOptions["confirmWallet"]): Promise<SubmitPaymentBatchResult> {
  const blocked: SubmitPaymentBatchResult = { status: "blocked", message: "Browser coordination/storage, wallet context or the saved attempt could not be validated. Nothing new was submitted." };
  return withAccountLock(options.source, options.withLock, blocked, async () => {
    const current = readTestnetPaymentBatchAttempt(options.storage, options.source);
    if (current.status !== "stored") return blocked;
    const attempt = current.attempt, key = paymentBatchAttemptStorageKey(options.source);
    const original = options.storage.getItem(key);
    const prior = await verifyBatch(attempt, options);
    const classified = await classifyBatch(attempt, prior, options);
    if (!submit || classified.status !== "pending" || prior.status !== "not_found" || options.signal?.aborted ||
        (options.now ?? (() => new Date()))().getTime() >= Number(attempt.preview.maxTime) * 1000) return classified;
    if (hasOtherTestnetAttempt(options.storage, options.source, key) || !await submit(options.source)) return blocked;
    // Only a fresh readiness check is rebuilt. Its envelope is never signed, stored or broadcast.
    const csv = "recipient,amount,asset\n" + attempt.preview.rows.map(row => `${row.destination},${row.amount},${row.asset.type === "native" ? "XLM" : `${row.asset.code}:${row.asset.issuer}`}`).join("\n");
    const fresh = await buildUnsignedTestnetPaymentBatch(options.source, csv, options);
    if (!fresh.ok) return { status: "blocked", message: fresh.message };
    if (fresh.preview.sourceAccountSequence !== attempt.preview.sourceAccountSequence || BigInt(fresh.preview.feeStroops) > BigInt(attempt.preview.feeStroops)) return { status: "blocked", message: "Source sequence or fee requirements changed. Preserve the original signed attempt." };
    if (!await submit(options.source) || options.signal?.aborted || options.storage.getItem(key) !== original ||
        hasOtherTestnetAttempt(options.storage, options.source, key) ||
        (options.now ?? (() => new Date()))().getTime() >= Number(attempt.preview.maxTime) * 1000) return blocked;
    const marked = { ...attempt, broadcastRequested: true };
    const serialized = serializeAttempt(marked);
    options.storage.setItem(key, serialized);
    if (options.storage.getItem(key) !== serialized || readTestnetPaymentBatchAttempt(options.storage, options.source).status !== "stored") return blocked;
    try {
      await bounded(options, signal => (options.fetchImpl ?? fetch)(`${STELLAR_TESTNET_HORIZON_URL}/transactions`, {
        method: "POST", redirect: "error", credentials: "omit", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ tx: attempt.signedXdr }), signal,
      }));
    } catch { /* A lost response may already have settled. Only query the original hash. */ }
    return classifyBatch(marked, await verifyBatch(marked, options), options);
  });
}
/** Explicit submission or identical-envelope retry; always reconciles the original hash first. */
export function submitPersistedTestnetPaymentBatchAttempt(options: SubmitBatchOptions): Promise<SubmitPaymentBatchResult> { return resolveBatch(options, options.confirmWallet); }
/** Read-only recovery; never builds, signs or submits. */
export function reconcilePersistedTestnetPaymentBatchAttempt(options: ResolveBatchOptions): Promise<SubmitPaymentBatchResult> { return resolveBatch(options); }

export function decodeUnsignedTestnetPaymentBatchXdr(xdr: unknown): { ok: true; value: { source: string; sequence: string; feeStroops: string; minTime: string; maxTime: string; rows: BatchPaymentRow[] } } | { ok: false; message: string } {
  try {
    if (typeof xdr !== "string" || !xdr || xdr.length > 100_000) return { ok: false, message: "Unsigned XDR is required." };
    const transaction = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(transaction instanceof Transaction) || transaction.signatures.length !== 0 || transaction.memo.type !== "none" || !transaction.timeBounds || transaction.operations.length < 1 || transaction.operations.length > MAX_BATCH_ROWS || !isValidStellarPublicKey(transaction.source)) return { ok: false, message: "Envelope is not an unsigned bounded Testnet batch." };
    const rows: BatchPaymentRow[] = [];
    for (const [index, operation] of transaction.operations.entries()) {
      if (operation.type !== "payment" || operation.source !== undefined || !parseStellarDestination(operation.destination)) return { ok: false, message: `Operation ${index + 1} is not a supported classic payment.` };
      const amount = parsePaymentAmount(operation.amount);
      if (!amount.ok || amount.value.minorUnits <= BigInt(0)) return { ok: false, message: `Operation ${index + 1} has an invalid amount.` };
      const asset: PaymentAsset = operation.asset.isNative() ? { type: "native", code: "XLM" } : { type: "issued", code: operation.asset.getCode(), issuer: operation.asset.getIssuer() ?? "" };
      if (asset.type === "issued" && (!ASSET_CODE.test(asset.code) || !isValidStellarPublicKey(asset.issuer))) return { ok: false, message: `Operation ${index + 1} has an invalid asset.` };
      rows.push({ rowNumber: index + 2, destination: operation.destination, amount: amount.value.value, amountStroops: amount.value.minorUnits, asset });
    }
    if (!INTEGER.test(transaction.fee) || BigInt(transaction.fee) < BigInt(100) || !/^\d+$/.test(transaction.timeBounds.minTime) || !INTEGER.test(transaction.timeBounds.maxTime) || BigInt(transaction.timeBounds.maxTime) <= BigInt(transaction.timeBounds.minTime)) return { ok: false, message: "Envelope fee or time bounds are invalid." };
    return { ok: true, value: { source: transaction.source, sequence: transaction.sequence, feeStroops: transaction.fee, minTime: transaction.timeBounds.minTime, maxTime: transaction.timeBounds.maxTime, rows } };
  } catch { return { ok: false, message: "XDR could not be decoded as an unsigned Testnet payment batch." }; }
}
