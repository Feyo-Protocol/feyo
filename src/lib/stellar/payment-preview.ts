import { readHorizon, rpcDeadline, type ReadObservation } from "./read-provider";
import { readRpcAccount, readRpcFeeStats } from "./rpc-accounts";
import { paymentSignerError, signerLimit } from "./signers";
import {
  Account,
  Asset,
  Memo,
  Operation,
  Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import type { PaymentAsset, PaymentIntent } from "../payments/intent";
import { parsePaymentMemo, type PaymentMemo } from "../payments/memo";
import { parsePaymentAmount } from "../payments/money";
import { assessIssuedAssetPaymentAccounts } from "./issued-asset-readiness";
import { fetchLatestTestnetBaseReserve } from "./account-balances";
import { calculateSpendableXlm, formatStroopsAsXlm } from "./spendable-xlm";
import { isValidStellarDestinationAddress, isValidStellarPublicKey, parseStellarDestination } from "./address";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "./network";

/**
 * Unsigned classic-payment preview for Stellar Testnet.
 *
 * This module reads public account and fee context from Testnet Horizon and
 * builds an UNSIGNED native-XLM payment envelope for human review. It never
 * requests a signature, handles private keys, submits a transaction or
 * reports a payment as sent or verified.
 */

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
/** Validity window applied to the envelope's time bounds. */
export const DEFAULT_PREVIEW_VALIDITY_SECONDS = 300;
const MIN_PREVIEW_VALIDITY_SECONDS = 60;
const MAX_PREVIEW_VALIDITY_SECONDS = 900;
/** Stellar's protocol minimum base fee per operation, in stroops. */
const MIN_BASE_FEE_STROOPS = BigInt(100);
/**
 * Fail-closed ceiling for a single-operation Testnet preview (0.01 XLM). A
 * higher fee indicates surge pricing or a bad response and is not silently used.
 */
export const MAX_PREVIEW_FEE_STROOPS = BigInt(100_000);
const SEQUENCE_PATTERN = /^(?:0|[1-9]\d{0,18})$/;
const STROOP_INTEGER_PATTERN = /^[1-9]\d{0,18}$/;
const STELLAR_AMOUNT_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/;
const MAX_INT64 = BigInt("9223372036854775807");

export type UnsignedPaymentPreviewErrorCode =
  | "invalid_request"
  | "unsupported_asset"
  | "unsupported_network"
  | "insufficient_signer_weight"
  | "invalid_source"
  | "invalid_destination"
  | "same_source_and_destination"
  | "memo_required"
  | "unfunded_source"
  | "unfunded_destination"
  | "destination_already_exists"
  | "base_reserve_unavailable"
  | "below_minimum_balance"
  | "insufficient_source_balance"
  | "issued_asset_not_ready"
  | "fee_unavailable"
  | "fee_too_high"
  | "malformed_response"
  | "horizon_unavailable"
  | "build_failed"
  | "cancelled";

export interface UnsignedPaymentPreviewError {
  code: UnsignedPaymentPreviewErrorCode;
  message: string;
  observations?: { source: ReadObservation; recipient: ReadObservation; fee: ReadObservation; baseReserve?: ReadObservation };
}

/** Facts decoded back out of the unsigned XDR, never copied from inputs. */
export interface DecodedUnsignedTestnetPayment {
  network: "testnet";
  networkPassphrase: string;
  /** Explicitly chosen by the caller; never inferred from destination state. */
  operationType: "payment" | "create_account";
  source: string;
  destination: string;
  asset: PaymentAsset;
  /** Canonical decimal amount, e.g. "1.87". */
  amount: string;
  /** Exact integer amount in stroops as a decimal string. */
  amountStroops: string;
  /** Total fee for the transaction in stroops. */
  feeStroops: string;
  /** Sequence number the transaction will consume. */
  sequence: string;
  /** Unix seconds; inclusive lower bound. */
  minTime: string;
  /** Unix seconds; the envelope is invalid on the network after this time. */
  maxTime: string;
  operationCount: 1;
  signatureCount: 0;
  memo: "none" | PaymentMemo;
}

export interface UnsignedTestnetPaymentPreview extends DecodedUnsignedTestnetPayment {
  intentId: string;
  idempotencyKey: string;
  /** Base64 unsigned TransactionEnvelope XDR. Not signed. Not submitted. */
  unsignedXdr: string;
  /** Source account sequence reported by Horizon when the preview was built. */
  sourceAccountSequence: string;
  sourceNativeBalance: string;
  /** Latest-ledger base reserve, present only for an explicit createAccount preview. */
  baseReserveStroops?: string;
  /** Two base reserves: the minimum starting balance for a newly created account. */
  minimumBalanceStroops?: string;
  minimumNativeReserve: string;
  nativeSellingLiabilities: string;
  spendableNativeBalance: string;
  observedAt: string;
  latestLedger?: number;
  rpcUsed?: boolean;
  observations?: { source: ReadObservation; recipient: ReadObservation; fee: ReadObservation; baseReserve?: ReadObservation };
  signed: false;
  submitted: false;
}

export type BuildUnsignedTestnetPaymentPreviewResult =
  | { ok: true; preview: UnsignedTestnetPaymentPreview }
  | { ok: false; error: UnsignedPaymentPreviewError };

export interface BuildUnsignedTestnetPaymentPreviewOptions {
  /** Injected only for deterministic tests; request URLs remain canonical Testnet Horizon. */
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Deadline for all Horizon requests and response bodies. Defaults to 10 seconds. */
  timeoutMs?: number;
  /** Envelope validity window. Defaults to 300 seconds; bounded to 60-900. */
  validitySeconds?: number;
  /** Only the dedicated shared-account flow may set this. Regular signing still checks its own signer policy. */
  sharedAccount?: boolean;
  /** Explicit operation choice. A missing payment never becomes a createAccount silently. */
  operationType?: "payment" | "create_account";
  now?: () => Date;
}

function failure(
  code: UnsignedPaymentPreviewErrorCode,
  message: string
): { ok: false; error: UnsignedPaymentPreviewError } {
  return { ok: false, error: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stroopsToXlm(stroops: bigint): string {
  const value = stroops.toString().padStart(8, "0");
  const whole = value.slice(0, -7).replace(/^0+(?=\d)/, "");
  const fraction = value.slice(-7).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

class PreviewAbort extends Error {
  constructor(readonly result: { ok: false; error: UnsignedPaymentPreviewError }) {
    super(result.error.message);
  }
}

type HorizonJson = { status: number; body: unknown; observation: ReadObservation; latestLedger?: number; rpcUsed?: boolean };

async function getHorizonJson(path: string, fetchImpl: typeof fetch, signal: AbortSignal, timeoutMs: number, asset?: PaymentAsset): Promise<HorizonJson> {
  const read = await readHorizon(`${STELLAR_TESTNET_HORIZON_URL}${path}`, fetchImpl, timeoutMs, signal);
  if (read.kind === "malformed") throw new PreviewAbort(failure("malformed_response", "Stellar Testnet Horizon returned a response that was not valid JSON."));
  if (read.kind === "response" && read.status < 500) {
    if (read.status !== 404 && (read.status < 200 || read.status >= 300)) throw new PreviewAbort(failure("horizon_unavailable", `Stellar Testnet Horizon returned HTTP ${read.status}. No preview was built.`));
    const bodyLedger = isRecord(read.body) && path === "/fee_stats" ? Number(read.body.last_ledger) : 0;
    const observation = { ...read.observation, ledger: read.observation.ledger ?? (Number.isSafeInteger(bodyLedger) && bodyLedger > 0 ? bodyLedger : undefined) };
    return { status: read.status, body: read.body, latestLedger: observation.ledger, observation };
  }
  return rpcDeadline(async inner => {
    if (path === "/fee_stats") {
      const fee = await readRpcFeeStats(fetchImpl, inner);
      return { status: 200, body: fee, rpcUsed: true, observation: { provider: "Stellar RPC", ledger: fee.latestLedger } };
    }
    const address = decodeURIComponent(path.slice("/accounts/".length));
    const assets = asset?.type === "issued" ? [new Asset(asset.code, asset.issuer)] : [];
    const account = await readRpcAccount(address, assets, fetchImpl, inner, true);
    return { status: account.status === "found" ? 200 : 404, body: account.status === "found" ? account.account : null, latestLedger: account.ledger, rpcUsed: true, observation: { provider: "Stellar RPC", ledger: account.ledger } };
  }, timeoutMs, signal);
}

interface SourceAccountContext {
  sequence: string;
  nativeBalance: string;
  minimumReserve: string;
  sellingLiabilities: string;
  spendable: string;
  spendableStroops: string;
}

export function samePaymentAsset(left: PaymentAsset, right: PaymentAsset): boolean {
  return left.type === right.type && left.code === right.code &&
    (left.type === "native" || (right.type === "issued" && left.issuer === right.issuer));
}

function parseSourceAccount(body: unknown, source: string, baseReserveInStroops: string): SourceAccountContext {
  const malformed = (details: string) =>
    new PreviewAbort(failure("malformed_response", `Horizon source account response could not be used: ${details}`));
  if (!isRecord(body)) throw malformed("expected an account object.");
  if (body.account_id !== source) throw malformed("account_id did not match the connected source account.");
  if (typeof body.sequence !== "string" || !SEQUENCE_PATTERN.test(body.sequence)) {
    throw malformed("sequence was missing or not an integer string.");
  }
  if (BigInt(body.sequence) >= MAX_INT64) throw malformed("sequence is exhausted.");
  if (!Array.isArray(body.balances)) throw malformed("balances were missing.");
  const nativeLines = body.balances.filter((line) => isRecord(line) && line.asset_type === "native");
  if (nativeLines.length !== 1) throw malformed("expected exactly one native XLM balance.");
  const balance = (nativeLines[0] as Record<string, unknown>).balance;
  if (typeof balance !== "string" || !STELLAR_AMOUNT_PATTERN.test(balance)) {
    throw malformed("native balance was not an exact decimal string.");
  }
  const nativeEntry = nativeLines[0] as Record<string, unknown>;
  const spendable = calculateSpendableXlm({
    balance,
    sellingLiabilities: nativeEntry.selling_liabilities,
    subentryCount: body.subentry_count,
    numSponsoring: body.num_sponsoring,
    numSponsored: body.num_sponsored,
    baseReserveInStroops,
  });
  if (!spendable) throw malformed("account reserve counters, native offer liabilities, or latest-ledger base reserve were invalid.");
  return {
    sequence: body.sequence,
    nativeBalance: balance,
    minimumReserve: formatStroopsAsXlm(spendable.minimumReserveStroops),
    sellingLiabilities: formatStroopsAsXlm(spendable.sellingLiabilitiesStroops),
    spendable: formatStroopsAsXlm(spendable.spendableStroops),
    spendableStroops: spendable.spendableStroops.toString(),
  };
}

function parseDestinationAccount(body: unknown, destination: string, memo?: PaymentMemo): void {
  if (!isRecord(body) || body.account_id !== destination) {
    throw new PreviewAbort(
      failure("malformed_response", "Horizon destination account response did not match the requested destination.")
    );
  }
  if (body.data !== undefined && !isRecord(body.data)) {
    throw new PreviewAbort(failure("malformed_response", "Horizon destination account data was malformed."));
  }
  const memoRequired = isRecord(body.data) ? body.data["config.memo_required"] : undefined;
  if (memoRequired !== undefined && typeof memoRequired !== "string") {
    throw new PreviewAbort(failure("malformed_response", "Horizon destination memo requirement was malformed."));
  }
  if (memoRequired === "MQ==" && memo === undefined) {
    throw new PreviewAbort(failure("memo_required", "The destination requires a memo under SEP-29. Add the exact memo supplied by the recipient before building a preview."));
  }
}

/**
 * Chooses a per-operation fee from Horizon fee statistics: the 70th
 * percentile of recently charged fees, never below the last ledger base fee
 * or protocol minimum. Fees above the preview ceiling fail closed.
 */
function parseFeeStats(body: unknown): bigint {
  if (!isRecord(body) || !isRecord(body.fee_charged)) {
    throw new PreviewAbort(failure("fee_unavailable", "Horizon fee statistics were missing or malformed. No preview was built."));
  }
  const base = body.last_ledger_base_fee;
  const p70 = body.fee_charged.p70;
  if (typeof base !== "string" || !STROOP_INTEGER_PATTERN.test(base) || typeof p70 !== "string" || !STROOP_INTEGER_PATTERN.test(p70)) {
    throw new PreviewAbort(failure("fee_unavailable", "Horizon fee statistics did not include integer stroop fees. No preview was built."));
  }
  let fee = BigInt(p70);
  if (fee < BigInt(base)) fee = BigInt(base);
  if (fee < MIN_BASE_FEE_STROOPS) fee = MIN_BASE_FEE_STROOPS;
  if (fee > MAX_PREVIEW_FEE_STROOPS) {
    throw new PreviewAbort(
      failure(
        "fee_too_high",
        `Recent Testnet fees (${fee} stroops) exceed Feyo's ${MAX_PREVIEW_FEE_STROOPS} stroop preview ceiling. Try again later.`
      )
    );
  }
  return fee;
}

/**
 * Decodes unsigned XDR and checks that it is exactly one classic payment with
 * no signatures, bounded time and a supported text or ID memo. Anything else fails closed.
 *
 * Unsigned envelope XDR does not carry a network passphrase: the passphrase
 * only enters the transaction hash that is signed. This decoder therefore
 * cannot prove the network. Testnet binding is enforced by the builder and
 * must be enforced again by any later signing step.
 */
export function decodeUnsignedTestnetPaymentXdr(
  unsignedXdr: unknown
): { ok: true; value: DecodedUnsignedTestnetPayment } | { ok: false; error: UnsignedPaymentPreviewError } {
  const invalid = (message: string) => failure("build_failed", message);
  if (typeof unsignedXdr !== "string" || unsignedXdr.length === 0) {
    return invalid("Unsigned XDR must be a non-empty base64 string.");
  }

  let decoded: unknown;
  try {
    decoded = TransactionBuilder.fromXDR(unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  } catch (error) {
    return invalid(`XDR could not be decoded as a Testnet transaction: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!(decoded instanceof Transaction)) return invalid("Fee-bump transactions are not supported.");
  const tx = decoded;

  if (tx.signatures.length !== 0) return invalid("Transaction already carries signatures; a preview must be unsigned.");
  let memo: DecodedUnsignedTestnetPayment["memo"] = "none";
  if (tx.memo.type === "text") {
    let textValue: string;
    try { textValue = typeof tx.memo.value === "string" ? tx.memo.value : tx.memo.value instanceof Uint8Array ? new TextDecoder("utf-8", { fatal: true }).decode(tx.memo.value) : (() => { throw new Error("missing memo"); })(); }
    catch { return invalid("Text memo was not valid UTF-8."); }
    const parsedMemo = parsePaymentMemo({ type: "text", value: textValue });
    if (!parsedMemo || parsedMemo.type !== "text") return invalid("Text memo must fit within 28 UTF-8 bytes.");
    memo = parsedMemo;
  } else if (tx.memo.type === "id") {
    const parsedMemo = parsePaymentMemo({ type: "id", value: String(tx.memo.value) });
    if (!parsedMemo || parsedMemo.type !== "id") return invalid("Memo ID must fit within unsigned 64-bit range.");
    memo = parsedMemo;
  } else if (tx.memo.type !== "none") return invalid("Only text and ID memos are supported in this preview.");
  if (!isValidStellarPublicKey(tx.source)) return invalid("Transaction source must be a G... public key; muxed accounts are not supported.");
  if (tx.operations.length !== 1) return invalid("Preview transaction must contain exactly one operation.");
  const operation = tx.operations[0];
  if (operation.source !== undefined) return invalid("Operation-level source accounts are not supported.");
  let operationType: "payment" | "create_account";
  let destination: string;
  let asset: PaymentAsset;
  let amount;
  if (operation.type === "payment") {
    operationType = "payment";
    if (!isValidStellarDestinationAddress(operation.destination)) return invalid("Payment destination must be a valid G... or muxed M... address.");
    destination = operation.destination;
    asset = operation.asset.isNative()
      ? { type: "native", code: "XLM" }
      : { type: "issued", code: operation.asset.getCode(), issuer: operation.asset.getIssuer() ?? "" };
    if (asset.type === "issued" && (!/^[A-Za-z0-9]{1,12}$/.test(asset.code) || !isValidStellarPublicKey(asset.issuer))) {
      return invalid("The decoded issued asset has an invalid code or issuer.");
    }
    amount = parsePaymentAmount(operation.amount);
  } else if (operation.type === "createAccount") {
    operationType = "create_account";
    if (memo !== "none") return invalid("Account creation with a memo is not supported by this attempt format.");
    if (!isValidStellarPublicKey(operation.destination)) return invalid("Account creation destination must be a plain G... address; muxed accounts are not supported.");
    destination = operation.destination;
    asset = { type: "native", code: "XLM" };
    amount = parsePaymentAmount(operation.startingBalance);
  } else {
    return invalid("Preview operation must be a classic payment or a create account operation.");
  }
  if (!amount.ok) return invalid(`Amount could not be read exactly: ${amount.error.message}`);
  if (!tx.timeBounds || !/^\d+$/.test(tx.timeBounds.minTime) || !/^[1-9]\d*$/.test(tx.timeBounds.maxTime)) {
    return invalid("Preview transaction must have a bounded maximum time.");
  }
  if (BigInt(tx.timeBounds.maxTime) <= BigInt(tx.timeBounds.minTime)) {
    return invalid("Transaction maxTime must be after minTime.");
  }
  if (!STROOP_INTEGER_PATTERN.test(tx.fee) || !SEQUENCE_PATTERN.test(tx.sequence)) {
    return invalid("Transaction fee or sequence was not an integer.");
  }

  return {
    ok: true,
    value: {
      network: "testnet",
      networkPassphrase: tx.networkPassphrase,
      operationType,
      source: tx.source,
      destination,
      asset,
      amount: amount.value.value,
      amountStroops: amount.value.minorUnits.toString(),
      feeStroops: tx.fee,
      sequence: tx.sequence,
      minTime: tx.timeBounds.minTime,
      maxTime: tx.timeBounds.maxTime,
      operationCount: 1,
      signatureCount: 0,
      memo,
    },
  };
}

/**
 * Builds a reviewable, UNSIGNED native-XLM Testnet payment from a validated
 * draft intent and the connected public source address.
 *
 * It reads the source account (sequence, native balance), confirms the
 * destination account exists, and reads fee statistics from canonical Testnet
 * Horizon. The built XDR is decoded again and every field is checked against
 * the intent before a preview is returned.
 */
export async function buildUnsignedTestnetPaymentPreview(
  sourceInput: unknown,
  intent: PaymentIntent,
  options: BuildUnsignedTestnetPaymentPreviewOptions = {}
): Promise<BuildUnsignedTestnetPaymentPreviewResult> {
  if (!isRecord(intent)) return failure("invalid_request", "A validated payment intent is required. No Horizon request was made.");
  if (intent.network !== "testnet") {
    return failure("unsupported_network", "Only Stellar Testnet previews are supported. Mainnet is out of scope. No Horizon request was made.");
  }
  if (!isRecord(intent.asset) ||
    !((intent.asset.type === "native" && intent.asset.code === "XLM") ||
      (intent.asset.type === "issued" && typeof intent.asset.code === "string" && /^[A-Za-z0-9]{1,12}$/.test(intent.asset.code) && isValidStellarPublicKey(intent.asset.issuer)))) {
    return failure("unsupported_asset", "Select native XLM or an issued asset with an exact code and valid issuer. No Horizon request was made.");
  }
  if (intent.status !== "draft") {
    return failure("invalid_request", "Only draft intents can be previewed. No Horizon request was made.");
  }
  const source = typeof sourceInput === "string" ? sourceInput.trim() : "";
  if (!isValidStellarPublicKey(source)) {
    return failure("invalid_source", "Connect a Stellar Testnet wallet with a valid public address (G...). No Horizon request was made.");
  }
  const parsedDestination = parseStellarDestination(intent.destination);
  if (!parsedDestination) {
    return failure("invalid_destination", "The intent destination must be a valid Stellar G... or muxed M... payment address. No Horizon request was made.");
  }
  if (source === parsedDestination.baseAddress) {
    return failure("same_source_and_destination", "Source and destination resolve to the same on-ledger account. No Horizon request was made.");
  }
  if (intent.asset.type === "issued" && (source === intent.asset.issuer || intent.destination === intent.asset.issuer)) {
    return failure("unsupported_asset", "Issuer account payments require separate handling. Use distinct non-issuer source and destination accounts.");
  }
  // Re-derive stroops from the canonical decimal string; never trust a
  // caller-mutated bigint or a floating-point value.
  const amount = parsePaymentAmount(intent.amount?.value);
  if (!amount.ok || amount.value.minorUnits !== intent.amount.minorUnits) {
    return failure("invalid_request", "The intent amount is not an exact, consistent Stellar amount. No Horizon request was made.");
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    return failure("invalid_request", `Timeout must be between 1 and ${MAX_TIMEOUT_MS} ms. No Horizon request was made.`);
  }
  const validitySeconds = options.validitySeconds ?? DEFAULT_PREVIEW_VALIDITY_SECONDS;
  if (
    !Number.isSafeInteger(validitySeconds) ||
    validitySeconds < MIN_PREVIEW_VALIDITY_SECONDS ||
    validitySeconds > (options.sharedAccount ? 86_400 : MAX_PREVIEW_VALIDITY_SECONDS)
  ) {
    return failure(
      "invalid_request",
      `Preview validity must be between ${MIN_PREVIEW_VALIDITY_SECONDS} and ${MAX_PREVIEW_VALIDITY_SECONDS} seconds. No Horizon request was made.`
    );
  }
  const operationType = options.operationType ?? "payment";
  if (operationType !== "payment" && operationType !== "create_account") {
    return failure("invalid_request", "Operation must be a payment or an explicitly chosen create account. No Horizon request was made.");
  }
  if (operationType === "create_account") {
    if (intent.memo !== undefined) return failure("invalid_request", "Text and ID memos are supported for classic payments only. Remove the memo before creating a new account.");
    if (intent.asset.type !== "native") {
      return failure("unsupported_asset", "Creating a new account funds it with native XLM only. Issued assets to new accounts are out of scope. No Horizon request was made.");
    }
    if (parsedDestination.muxedId !== undefined) {
      return failure("invalid_destination", "A new account must be created for a plain G... address, not a muxed M... address. No Horizon request was made.");
    }
  }
  if (options.signal?.aborted) return failure("cancelled", "Preview was cancelled.");

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return failure("horizon_unavailable", "No fetch implementation is available for Stellar Testnet Horizon.");
  }
  const now = options.now ?? (() => new Date());

  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let parentAbortListener: (() => void) | undefined;

  const work = (async (): Promise<BuildUnsignedTestnetPaymentPreviewResult> => {
    try {
      const reads = await Promise.allSettled([
        getHorizonJson(`/accounts/${encodeURIComponent(source)}`, fetchImpl, controller.signal, timeoutMs, intent.asset),
        getHorizonJson(`/accounts/${encodeURIComponent(parsedDestination.baseAddress)}`, fetchImpl, controller.signal, timeoutMs, intent.asset),
        getHorizonJson("/fee_stats", fetchImpl, controller.signal, timeoutMs),
      ]);
      // A confirmed missing account remains missing even if a different read failed.
      if (reads.some(read => read.status === "rejected")) {
        if (reads[0].status === "fulfilled" && reads[0].value.status === 404) return failure("unfunded_source", "The connected source account does not exist on Stellar Testnet.");
        if (reads[1].status === "fulfilled" && reads[1].value.status === 404 && operationType === "payment") return failure("unfunded_destination", "The destination account does not exist on Stellar Testnet.");
        if (reads[1].status === "fulfilled" && reads[1].value.status === 200 && operationType === "create_account") return failure("destination_already_exists", "The destination already exists. Build a fresh payment preview instead of creating the account again.");
      }
      const [sourceResponse, destinationResponse, feeResponse] = reads.map(read => {
        if (read.status === "rejected") throw read.reason;
        return read.value;
      });

      const observations: { source: ReadObservation; recipient: ReadObservation; fee: ReadObservation; baseReserve?: ReadObservation } = {
        source: sourceResponse.observation, recipient: destinationResponse.observation, fee: feeResponse.observation,
      };
      function observedFailure(code: UnsignedPaymentPreviewErrorCode, message: string): BuildUnsignedTestnetPaymentPreviewResult {
        return { ok: false, error: { code, message, observations } };
      }
      if (sourceResponse.status === 404) {
        return observedFailure("unfunded_source", "The connected source account does not exist on Stellar Testnet. Fund it with Friendbot before preparing a payment.");
      }
      if (operationType === "create_account") {
        if (destinationResponse.status === 200) {
          return observedFailure("destination_already_exists", "The destination already exists on Stellar Testnet. Build a fresh payment preview; no account creation was prepared.");
        }
        if (destinationResponse.status !== 404) {
          return observedFailure("horizon_unavailable", "The destination account could not be checked. No account creation was prepared.");
        }
      } else if (destinationResponse.status === 404) {
        return observedFailure(
          "unfunded_destination",
          "The destination account does not exist on Stellar Testnet. Choose the explicit create-account option to fund a brand-new wallet."
        );
      }
      if (feeResponse.status === 404) {
        return observedFailure("fee_unavailable", "Horizon fee statistics were not available. No preview was built.");
      }

      const reserve = await fetchLatestTestnetBaseReserve({ fetchImpl, signal: controller.signal, timeoutMs });
      if (!reserve.ok) {
        return observedFailure(
          reserve.error.code === "malformed_response" ? "malformed_response" : "horizon_unavailable",
          `The latest Testnet ledger reserve could not be verified (${reserve.error.message}). No preview was built.`,
        );
      }

      const account = parseSourceAccount(sourceResponse.body, source, reserve.value.baseReserveInStroops);
      const signerError = paymentSignerError(sourceResponse.body, source);
      if (signerError && !(options.sharedAccount && signerError === signerLimit)) return observedFailure(signerError === signerLimit ? "insufficient_signer_weight" : "malformed_response", signerError);
      if (operationType === "payment") parseDestinationAccount(destinationResponse.body, parsedDestination.baseAddress, intent.memo);
      const fee = parseFeeStats(feeResponse.body);

      observations.baseReserve = { provider: "Horizon", ledger: reserve.value.ledger };
      const baseReserveStroops = operationType === "create_account" ? reserve.value.baseReserveInStroops : undefined;
      const minimumBalanceStroops = baseReserveStroops === undefined ? undefined : (BigInt(baseReserveStroops) * BigInt(2)).toString();
      if (operationType === "create_account" && minimumBalanceStroops !== undefined && amount.value.minorUnits < BigInt(minimumBalanceStroops)) {
        return observedFailure(
          "below_minimum_balance",
          `A new Stellar account needs at least ${stroopsToXlm(BigInt(minimumBalanceStroops))} XLM (two base reserves). No account creation was prepared.`
        );
      }

      if (intent.asset.type === "issued") {
        const readiness = assessIssuedAssetPaymentAccounts(
          sourceResponse.body, destinationResponse.body, source, parsedDestination.baseAddress,
          intent.asset, amount.value.minorUnits.toString(), fee.toString(),
          reserve.value.baseReserveInStroops,
        );
        if (!readiness.ok) return observedFailure("issued_asset_not_ready", readiness.message);
      }

      const requiredXlm = (intent.asset.type === "native" ? amount.value.minorUnits : BigInt(0)) + fee;
      if (requiredXlm > BigInt(account.spendableStroops)) {
        return observedFailure(
          "insufficient_source_balance",
          `The source has ${account.spendable} spendable XLM after ${account.minimumReserve} XLM reserved and ${account.sellingLiabilities} XLM committed to offers; ${formatStroopsAsXlm(requiredXlm)} XLM is required for this payment and fee.`
        );
      }

      const observedAt = now();
      const minTime = Math.floor(observedAt.getTime() / 1000);
      const maxTime = minTime + validitySeconds;

      let unsignedXdr: string;
      try {
        unsignedXdr = new TransactionBuilder(new Account(source, account.sequence), {
          fee: fee.toString(),
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          timebounds: { minTime, maxTime },
        })
          .addOperation(
            operationType === "create_account"
              ? Operation.createAccount({ destination: parsedDestination.address, startingBalance: amount.value.value })
              : Operation.payment({
                  destination: intent.destination,
                  asset: intent.asset.type === "native" ? Asset.native() : new Asset(intent.asset.code, intent.asset.issuer),
                  amount: amount.value.value,
                })
          )
          .addMemo(intent.memo === undefined ? Memo.none() : intent.memo.type === "text" ? Memo.text(intent.memo.value) : Memo.id(intent.memo.value))
          .build()
          .toXDR();
      } catch (error) {
        return failure("build_failed", `The unsigned transaction could not be built: ${error instanceof Error ? error.message : String(error)}`);
      }

      const decoded = decodeUnsignedTestnetPaymentXdr(unsignedXdr);
      if (!decoded.ok) return decoded;
      const facts = decoded.value;
      const expectedSequence = (BigInt(account.sequence) + BigInt(1)).toString();
      if (
        facts.operationType !== operationType ||
        facts.source !== source ||
        facts.destination !== parsedDestination.address ||
        !samePaymentAsset(facts.asset, intent.asset) ||
        facts.amountStroops !== amount.value.minorUnits.toString() ||
        JSON.stringify(facts.memo) !== JSON.stringify(intent.memo ?? "none") ||
        facts.feeStroops !== fee.toString() ||
        facts.sequence !== expectedSequence ||
        facts.minTime !== String(minTime) ||
        facts.maxTime !== String(maxTime)
      ) {
        return failure("build_failed", "The decoded unsigned XDR did not exactly match the reviewed intent. No preview was returned.");
      }

      return {
        ok: true,
        preview: Object.freeze({
          ...facts,
          intentId: intent.intentId,
          idempotencyKey: intent.idempotencyKey,
          unsignedXdr,
          sourceAccountSequence: account.sequence,
          sourceNativeBalance: account.nativeBalance,
          ...(baseReserveStroops === undefined ? {} : { baseReserveStroops, minimumBalanceStroops }),
          minimumNativeReserve: account.minimumReserve,
          nativeSellingLiabilities: account.sellingLiabilities,
          spendableNativeBalance: account.spendable,
          observedAt: observedAt.toISOString(),
          latestLedger: reserve.value.ledger,
          ...((sourceResponse.rpcUsed || destinationResponse.rpcUsed || feeResponse.rpcUsed) ? { rpcUsed: true } : {}),
          observations,
          signed: false as const,
          submitted: false as const,
        }),
      };
    } catch (error) {
      if (error instanceof PreviewAbort) return error.result;
      if (options.signal?.aborted) return failure("cancelled", "Preview was cancelled.");
      return failure(
        "horizon_unavailable",
        `Could not reach Stellar Testnet Horizon: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  })();

  const deadline = new Promise<BuildUnsignedTestnetPaymentPreviewResult>((resolve) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      resolve(failure("horizon_unavailable", `Reading Testnet account and fee context exceeded ${timeoutMs} ms and was cancelled. No preview was built.`));
    }, timeoutMs + 10);
  });

  const cancelled = new Promise<BuildUnsignedTestnetPaymentPreviewResult>((resolve) => {
    if (!options.signal) return;
    parentAbortListener = () => {
      controller.abort();
      resolve(failure("cancelled", "Preview was cancelled."));
    };
    options.signal.addEventListener("abort", parentAbortListener, { once: true });
  });

  try {
    return await Promise.race([work, deadline, cancelled]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    if (parentAbortListener && options.signal) options.signal.removeEventListener("abort", parentAbortListener);
  }
}

export type ReviewPreviewErrorCode = "not_acknowledged" | "expired" | "tampered";

export interface ReviewedUnsignedTestnetPayment {
  preview: UnsignedTestnetPaymentPreview;
  reviewedAt: string;
}

const trustedReviews = new WeakMap<object, string>();

function reviewFingerprint(review: ReviewedUnsignedTestnetPayment): string {
  return JSON.stringify({ preview: review.preview, reviewedAt: review.reviewedAt });
}

/**
 * Explicit review step. Later signing milestones must require an object for
 * which `isReviewedUnsignedTestnetPayment()` is true; copied or serialized
 * review objects are not trusted.
 */
export function confirmUnsignedPaymentReview(
  preview: UnsignedTestnetPaymentPreview,
  input: { acknowledged: boolean; now?: () => Date }
): { ok: true; review: ReviewedUnsignedTestnetPayment } | { ok: false; code: ReviewPreviewErrorCode; message: string } {
  if (input.acknowledged !== true) {
    return { ok: false, code: "not_acknowledged", message: "Confirm that you reviewed every field before continuing." };
  }
  const decoded = decodeUnsignedTestnetPaymentXdr(preview?.unsignedXdr);
  if (
    !decoded.ok ||
    decoded.value.operationType !== preview.operationType ||
    decoded.value.source !== preview.source ||
    decoded.value.destination !== preview.destination ||
    JSON.stringify(decoded.value.memo) !== JSON.stringify(preview.memo) ||
    !samePaymentAsset(decoded.value.asset, preview.asset) ||
    decoded.value.amountStroops !== preview.amountStroops ||
    decoded.value.feeStroops !== preview.feeStroops ||
    decoded.value.sequence !== preview.sequence ||
    decoded.value.maxTime !== preview.maxTime
  ) {
    return { ok: false, code: "tampered", message: "The displayed preview no longer matches its unsigned XDR. Build a new preview." };
  }
  const reviewedAt = (input.now ?? (() => new Date()))();
  if (isUnsignedPaymentPreviewExpired(preview, reviewedAt)) {
    return { ok: false, code: "expired", message: "This preview has expired. Build a fresh preview with current account and fee data." };
  }
  const review = Object.freeze({ preview, reviewedAt: reviewedAt.toISOString() });
  trustedReviews.set(review, reviewFingerprint(review));
  return { ok: true, review };
}

export function isReviewedUnsignedTestnetPayment(value: unknown): value is ReviewedUnsignedTestnetPayment {
  return typeof value === "object" && value !== null && trustedReviews.has(value) &&
    trustedReviews.get(value) === reviewFingerprint(value as ReviewedUnsignedTestnetPayment);
}

/** True once the envelope's maxTime has passed; such a preview is stale. */
export function isUnsignedPaymentPreviewExpired(
  preview: Pick<UnsignedTestnetPaymentPreview, "maxTime">,
  at: Date = new Date()
): boolean {
  return BigInt(Math.floor(at.getTime() / 1000)) >= BigInt(preview.maxTime);
}
