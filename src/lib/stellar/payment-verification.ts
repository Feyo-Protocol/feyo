import { MAX_STROOPS, parsePaymentAmount } from "../payments/money";
import { parsePaymentMemo, type PaymentMemo } from "../payments/memo";
import { isValidStellarDestinationAddress, isValidStellarPublicKey, parseStellarDestination } from "./address";
import {
  STELLAR_TESTNET_HORIZON_URL,
  STELLAR_TESTNET_PASSPHRASE,
} from "./network";

/**
 * Read-only verification of a classic payment recorded by Stellar Testnet.
 *
 * This module never builds, signs, or submits transactions. A verified result
 * is created only after a successful transaction and one exact payment
 * operation have both been parsed from the configured Testnet Horizon client.
 */

const TRANSACTION_HASH_PATTERN = /^[a-fA-F0-9]{64}$/;
const ASSET_CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;

/** Time limit for one whole check, in milliseconds, when no `timeoutMs` is given. */
export const DEFAULT_VERIFICATION_TIMEOUT_MS = 10_000;

/** Native XLM, or an issued asset named by its exact code and issuer. The same code from another issuer is a different asset. */
export type TestnetPaymentAsset =
  | { type: "native"; code: "XLM" }
  | { type: "issued"; code: string; issuer: string };

/** The exact payment to look for. Create it with `prepareTestnetPaymentVerification`. */
export interface ExpectedTestnetPayment {
  network: "testnet";
  transactionHash: string;
  source: string;
  destination: string;
  /** Legacy callers expect a classic payment; account creation is explicit. */
  operationType?: "payment" | "create_account";
  /** Exact positive amount in stroops; JavaScript numbers are not accepted. */
  amountStroops: bigint;
  asset: TestnetPaymentAsset;
  /** undefined means unconstrained; null explicitly requires no memo. */
  memo?: PaymentMemo | null;
}

/** The form field that an input problem belongs to. */
export type VerificationInputField =
  | "transactionHash"
  | "source"
  | "destination"
  | "amount"
  | "assetCode"
  | "issuer"
  | "memo";

/** Text input for a check. `assetCode` and `issuer` are used only when `assetType` is `"issued"`. */
export interface TestnetPaymentVerificationFormInput {
  transactionHash: string;
  source: string;
  destination: string;
  amount: string;
  assetType: "native" | "issued";
  assetCode: string;
  issuer: string;
  memo?: PaymentMemo | null;
}

/** One problem with the input, with a message that can be shown to the user. */
export interface VerificationInputIssue {
  field: VerificationInputField;
  message: string;
}

/** Either a checked expectation or the list of input problems. `ok: true` says only that the input is well formed; nothing was looked up. */
export type PreparedTestnetPaymentVerification =
  | { ok: true; expected: ExpectedTestnetPayment }
  | { ok: false; issues: VerificationInputIssue[] };

/**
 * Converts user-facing decimal fields into the verifier's exact input type.
 * This is the shared preflight boundary used before any Horizon request.
 */
export function prepareTestnetPaymentVerification(
  input: TestnetPaymentVerificationFormInput
): PreparedTestnetPaymentVerification {
  const transactionHash = input.transactionHash.trim();
  const source = input.source.trim();
  const destination = input.destination.trim();
  const amountInput = input.amount.trim();
  const assetCode = input.assetCode.trim();
  const issuer = input.issuer.trim();
  const issues: VerificationInputIssue[] = [];

  if (!TRANSACTION_HASH_PATTERN.test(transactionHash)) {
    issues.push({
      field: "transactionHash",
      message: "Transaction hash must contain exactly 64 hexadecimal characters.",
    });
  }
  if (!isValidStellarPublicKey(source)) {
    issues.push({ field: "source", message: "Source must be a valid Stellar G... public key." });
  }
  if (!isValidStellarDestinationAddress(destination)) {
    issues.push({
      field: "destination",
      message: "Destination must be a valid Stellar G... or muxed M... payment address.",
    });
  }

  const amount = parsePaymentAmount(amountInput);
  if (!amount.ok) {
    issues.push({ field: "amount", message: amount.error.message });
  }

  let asset: TestnetPaymentAsset | undefined;
  if (input.assetType === "native") {
    asset = { type: "native", code: "XLM" };
  } else {
    if (!ASSET_CODE_PATTERN.test(assetCode)) {
      issues.push({
        field: "assetCode",
        message: "Asset code must contain 1 to 12 letters or numbers.",
      });
    }
    if (!isValidStellarPublicKey(issuer)) {
      issues.push({ field: "issuer", message: "Issuer must be a valid Stellar G... public key." });
    }
    if (ASSET_CODE_PATTERN.test(assetCode) && isValidStellarPublicKey(issuer)) {
      asset = { type: "issued", code: assetCode, issuer };
    }
  }

  if (input.memo !== undefined && input.memo !== null && !parsePaymentMemo(input.memo)) {
    issues.push({ field: "memo", message: "Memo must be valid text of at most 28 UTF-8 bytes or an unsigned 64-bit ID." });
  }

  if (issues.length > 0 || !amount.ok || asset === undefined) {
    return { ok: false, issues };
  }

  const expected: ExpectedTestnetPayment = {
    network: "testnet",
    transactionHash: transactionHash.toLowerCase(),
    source,
    destination,
    amountStroops: amount.value.minorUnits,
    asset,
    ...(input.memo === undefined ? {} : { memo: input.memo }),
  };
  const verifierIssues = validateExpectedPayment(expected);
  if (verifierIssues.length > 0) {
    return {
      ok: false,
      issues: verifierIssues.map((message) => ({ field: "transactionHash", message })),
    };
  }
  return { ok: true, expected };
}

/** The two read-only Horizon requests a check needs. The verifier refuses a client for another URL or network. */
export interface TestnetHorizonVerificationClient {
  readonly horizonUrl: string;
  readonly networkPassphrase: string;
  getTransaction(transactionHash: string, signal?: AbortSignal): Promise<Response>;
  getOperations(transactionHash: string, signal?: AbortSignal): Promise<Response>;
}

/** Options for `createTestnetHorizonVerificationClient`. */
export interface CreateTestnetHorizonClientOptions {
  /** Replaces the global `fetch`, for example in tests. */
  fetchImpl?: typeof fetch;
}

/** Creates a client locked to the official public Stellar Testnet Horizon URL. */
export function createTestnetHorizonVerificationClient(
  options: CreateTestnetHorizonClientOptions = {}
): TestnetHorizonVerificationClient {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const request = (path: string, signal?: AbortSignal): Promise<Response> => {
    if (typeof fetchImpl !== "function") {
      return Promise.reject(new Error("No fetch implementation is available."));
    }
    return fetchImpl(`${STELLAR_TESTNET_HORIZON_URL}${path}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal,
    });
  };

  return {
    horizonUrl: STELLAR_TESTNET_HORIZON_URL,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    getTransaction: (hash, signal) =>
      request(`/transactions/${encodeURIComponent(hash)}`, signal),
    getOperations: (hash, signal) =>
      request(
        `/transactions/${encodeURIComponent(hash)}/operations?limit=200&order=asc`,
        signal
      ),
  };
}

/** The Horizon request that a problem happened in. */
export type VerificationStage = "transaction" | "operations";
/** A part of the expected payment that the ledger does not match. */
export type PaymentMismatchField =
  | "source"
  | "destination"
  | "amount"
  | "asset"
  | "operation_type"
  | "memo";

/**
 * The matching payment operation read from Horizon. It is trusted only as the original object in the
 * process that made it: a copy or stored JSON is not evidence. Check with `isVerifiedTestnetPaymentEvidence`.
 */
export interface VerifiedTestnetPaymentEvidence {
  readonly network: "testnet";
  readonly networkPassphrase: typeof STELLAR_TESTNET_PASSPHRASE;
  readonly horizonUrl: string;
  readonly transactionHash: string;
  readonly ledger: number;
  readonly ledgerClosedAt: string;
  readonly operationId: string;
  readonly operationType: "payment" | "create_account";
  readonly source: string;
  readonly destination: string;
  /** Decimal string because evidence may be rendered or serialized without BigInt coercion. */
  readonly amountStroops: string;
  readonly asset: TestnetPaymentAsset;
  readonly memo: PaymentMemo | null;
  readonly verifiedAt: string;
}

/**
 * The result of one check. Only `verified` confirms the payment. Every other status says nothing
 * about other transactions.
 *
 * @status verified Proves: the Horizon server reported a successful Testnet transaction with this hash and at least one payment operation matching the source, destination, asset and amount. Does not prove: who controls the accounts, that an order was paid, that the match is unique, or anything about Mainnet.
 * @status not_found Proves: Horizon had no transaction with this hash when it was asked. Does not prove: that the payment failed or will not appear later.
 * @status failed Proves: Horizon reported that this transaction is on the ledger and failed, so it moved no payment. Does not prove: that no other transaction made the payment.
 * @status mismatched Proves: the transaction succeeded, but no single payment operation in it matches every expected field. Does not prove: that the expected payment was not made in another transaction.
 * @status invalid_request Proves: the expected payment or the options were not valid. Does not prove: anything about the ledger, because the check was refused.
 * @status unavailable Proves: the check did not finish because Horizon could not be read, timed out or was cancelled. Does not prove: that the payment succeeded or failed.
 * @status malformed Proves: Horizon answered with data that failed strict checks. Does not prove: that the payment succeeded or failed.
 */
export type TestnetPaymentVerificationResult =
  | { status: "verified"; evidence: VerifiedTestnetPaymentEvidence }
  | {
      status: "not_found";
      network: "testnet";
      transactionHash: string;
      message: string;
    }
  | {
      status: "failed";
      network: "testnet";
      transactionHash: string;
      ledger: number;
      message: string;
    }
  | {
      status: "mismatched";
      network: "testnet";
      transactionHash: string;
      ledger: number;
      mismatches: PaymentMismatchField[];
      paymentOperationCount: number;
      message: string;
    }
  | {
      status: "invalid_request";
      network: "testnet";
      issues: string[];
      message: string;
    }
  | {
      status: "unavailable";
      network: "testnet";
      transactionHash?: string;
      stage: VerificationStage;
      httpStatus?: number;
      details?: string;
      message: string;
    }
  | {
      status: "malformed";
      network: "testnet";
      transactionHash: string;
      stage: VerificationStage;
      details: string;
      message: string;
    };

const trustedEvidence = new WeakSet<object>();

/**
 * Runtime provenance check. Plain objects and deserialized booleans cannot
 * become trusted verification evidence without a new Horizon verification.
 */
export function isVerifiedTestnetPaymentEvidence(
  value: unknown
): value is VerifiedTestnetPaymentEvidence {
  return typeof value === "object" && value !== null && trustedEvidence.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidAsset(asset: unknown): asset is TestnetPaymentAsset {
  if (!isRecord(asset)) return false;
  if (asset.type === "native") return asset.code === "XLM" && asset.issuer === undefined;
  return (
    asset.type === "issued" &&
    typeof asset.code === "string" &&
    ASSET_CODE_PATTERN.test(asset.code) &&
    isValidStellarPublicKey(asset.issuer)
  );
}

function validateExpectedPayment(input: unknown): string[] {
  if (!isRecord(input)) return ["Expected payment details must be an object."];

  const issues: string[] = [];
  if (input.network !== "testnet") {
    issues.push("Only Stellar Testnet verification is supported.");
  }
  if (
    typeof input.transactionHash !== "string" ||
    !TRANSACTION_HASH_PATTERN.test(input.transactionHash)
  ) {
    issues.push("Transaction hash must contain exactly 64 hexadecimal characters.");
  }
  if (!isValidStellarPublicKey(input.source)) {
    issues.push("Source must be a valid Stellar public key.");
  }
  if (!isValidStellarDestinationAddress(input.destination)) {
    issues.push("Destination must be a valid Stellar G... or muxed M... payment address.");
  }
  if (input.operationType !== undefined && input.operationType !== "payment" && input.operationType !== "create_account") {
    issues.push("Operation type must be a payment or an explicit create account.");
  }
  if (input.operationType === "create_account") {
    if (!isValidStellarPublicKey(input.destination)) issues.push("A created account destination must be a plain G... address.");
    if (!isValidAsset(input.asset) || input.asset.type !== "native") issues.push("Account creation is funded with native XLM only.");
  }
  if (
    typeof input.amountStroops !== "bigint" ||
    input.amountStroops <= BigInt(0) ||
    input.amountStroops > MAX_STROOPS
  ) {
    issues.push("Amount must be a positive int64 value expressed as bigint stroops.");
  }
  if (!isValidAsset(input.asset)) {
    issues.push("Asset must be native XLM or an issued asset with an exact code and issuer.");
  }
  if (input.memo !== undefined && input.memo !== null) {
    const memo = parsePaymentMemo(input.memo);
    if (!memo) issues.push("Memo must be valid text of at most 28 UTF-8 bytes or an unsigned 64-bit ID.");
  }
  return issues;
}

function malformed(
  transactionHash: string,
  stage: VerificationStage,
  details: string
): TestnetPaymentVerificationResult {
  return {
    status: "malformed",
    network: "testnet",
    transactionHash,
    stage,
    details,
    message: `Stellar Testnet Horizon returned malformed ${stage} evidence.`,
  };
}

async function readJson(
  response: Response,
  transactionHash: string,
  stage: VerificationStage
): Promise<{ ok: true; payload: unknown } | { ok: false; result: TestnetPaymentVerificationResult }> {
  try {
    return { ok: true, payload: await response.json() };
  } catch (error) {
    return {
      ok: false,
      result: malformed(
        transactionHash,
        stage,
        `Response body was not valid JSON: ${error instanceof Error ? error.message : String(error)}`
      ),
    };
  }
}

interface ParsedTransaction {
  hash: string;
  source: string;
  ledger: number;
  successful: boolean;
  createdAt: string;
  operationCount: number;
  memo: PaymentMemo | null;
}

function parseTransaction(
  payload: unknown,
  expectedHash: string
): { ok: true; value: ParsedTransaction } | { ok: false; details: string } {
  if (!isRecord(payload)) return { ok: false, details: "Expected an object." };
  if (
    typeof payload.hash !== "string" ||
    payload.hash.toLowerCase() !== expectedHash
  ) {
    return { ok: false, details: "Transaction hash did not match the requested hash." };
  }
  if (!Number.isSafeInteger(payload.ledger) || (payload.ledger as number) <= 0) {
    return { ok: false, details: "Transaction ledger must be a positive safe integer." };
  }
  if (typeof payload.successful !== "boolean") {
    return { ok: false, details: "Transaction successful flag must be boolean." };
  }
  if (
    typeof payload.created_at !== "string" ||
    Number.isNaN(Date.parse(payload.created_at))
  ) {
    return { ok: false, details: "Transaction created_at must be a valid timestamp." };
  }
  if (!isValidStellarPublicKey(payload.source_account)) {
    return { ok: false, details: "Transaction source_account was invalid." };
  }
  if (!Number.isSafeInteger(payload.operation_count) || (payload.operation_count as number) < 0) {
    return { ok: false, details: "Transaction operation_count was invalid." };
  }

  let memo: PaymentMemo | null = null;
  if (payload.memo_type !== undefined || payload.memo !== undefined) {
    if (payload.memo_type === "none" && payload.memo === undefined) memo = null;
    else if (payload.memo_type === "text") {
      const parsedMemo = parsePaymentMemo({ type: "text", value: payload.memo });
      if (!parsedMemo || parsedMemo.type !== "text") return { ok: false, details: "Transaction text memo was malformed or exceeded 28 UTF-8 bytes." };
      memo = parsedMemo;
    } else if (payload.memo_type === "id") {
      const parsedMemo = parsePaymentMemo({ type: "id", value: typeof payload.memo === "number" && Number.isSafeInteger(payload.memo) ? String(payload.memo) : payload.memo });
      if (!parsedMemo || parsedMemo.type !== "id") return { ok: false, details: "Transaction ID memo was malformed or outside unsigned 64-bit range." };
      memo = parsedMemo;
    } else return { ok: false, details: "Transaction memo type was unsupported or malformed." };
  }

  return {
    ok: true,
    value: {
      hash: expectedHash,
      source: payload.source_account as string,
      ledger: payload.ledger as number,
      successful: payload.successful,
      createdAt: payload.created_at,
      operationCount: payload.operation_count as number,
      memo,
    },
  };
}

interface ParsedPaymentOperation {
  id: string;
  source: string;
  destination: string;
  amountStroops: bigint;
  asset: TestnetPaymentAsset;
}

/** Horizon keeps `to` as the base G-account and adds muxed fields when present. */
function parseHorizonDestination(value: Record<string, unknown>): string | null {
  const legacy = parseStellarDestination(value.to);
  if (!legacy) return null;
  const muxedAddress = value.to_muxed;
  const muxedId = value.to_muxed_id;
  if (muxedAddress === undefined && muxedId === undefined) return legacy.address;
  if (typeof muxedAddress !== "string") return null;
  const parsedMuxed = parseStellarDestination(muxedAddress);
  if (!parsedMuxed || parsedMuxed.baseAddress !== legacy.baseAddress) return null;
  if (muxedId !== undefined) {
    const id = typeof muxedId === "string" && /^(?:0|[1-9]\d{0,19})$/.test(muxedId)
      ? muxedId
      : typeof muxedId === "number" && Number.isSafeInteger(muxedId) && muxedId >= 0
        ? String(muxedId)
        : null;
    if (id === null || id !== (parsedMuxed.muxedId ?? "0")) return null;
  }
  return parsedMuxed.address;
}

function parsePaymentOperation(
  value: unknown,
  expectedHash: string,
  index: number
):
  | { ok: true; kind: "other" }
  | { ok: true; kind: "payment"; value: ParsedPaymentOperation }
  | { ok: true; kind: "create_account"; value: ParsedPaymentOperation }
  | { ok: false; details: string } {
  if (!isRecord(value)) {
    return { ok: false, details: `Operation at index ${index} was not an object.` };
  }
  if (
    typeof value.transaction_hash !== "string" ||
    value.transaction_hash.toLowerCase() !== expectedHash ||
    value.transaction_successful !== true
  ) {
    return {
      ok: false,
      details: `Operation at index ${index} was not successful evidence for the requested transaction.`,
    };
  }
  if (typeof value.type !== "string" || !isValidStellarPublicKey(value.source_account)) {
    return { ok: false, details: `Operation at index ${index} had invalid common fields.` };
  }
  if (value.type === "create_account") {
    if (typeof value.id !== "string" || value.id.length === 0) {
      return { ok: false, details: `Account creation at index ${index} had no valid id.` };
    }
    if (!isValidStellarPublicKey(value.account)) {
      return { ok: false, details: `Account creation at index ${index} had an invalid created account.` };
    }
    if (value.funder !== undefined && value.source_account !== value.funder) {
      return { ok: false, details: `Account creation at index ${index} had invalid funder fields.` };
    }
    const startingBalance = parsePaymentAmount(value.starting_balance);
    if (!startingBalance.ok) {
      return { ok: false, details: `Account creation at index ${index} had an invalid starting balance.` };
    }
    return {
      ok: true,
      kind: "create_account",
      value: {
        id: value.id,
        source: value.source_account as string,
        destination: value.account as string,
        amountStroops: startingBalance.value.minorUnits,
        asset: { type: "native", code: "XLM" },
      },
    };
  }
  if (value.type !== "payment") return { ok: true, kind: "other" };

  if (typeof value.id !== "string" || value.id.length === 0) {
    return { ok: false, details: `Payment operation at index ${index} had no valid id.` };
  }
  const destination = parseHorizonDestination(value);
  if (!isValidStellarPublicKey(value.from) || destination === null) {
    return { ok: false, details: `Payment operation at index ${index} had invalid or contradictory endpoints.` };
  }
  if (value.source_account !== value.from) {
    return {
      ok: false,
      details: `Payment operation at index ${index} had contradictory source fields.`,
    };
  }

  const amount = parsePaymentAmount(value.amount);
  if (!amount.ok) {
    return { ok: false, details: `Payment operation at index ${index} had an invalid amount.` };
  }

  let asset: TestnetPaymentAsset;
  if (value.asset_type === "native") {
    if (value.asset_code !== undefined || value.asset_issuer !== undefined) {
      return { ok: false, details: `Native payment operation at index ${index} had issued-asset fields.` };
    }
    asset = { type: "native", code: "XLM" };
  } else if (
    value.asset_type === "credit_alphanum4" ||
    value.asset_type === "credit_alphanum12"
  ) {
    const maximumCodeLength = value.asset_type === "credit_alphanum4" ? 4 : 12;
    if (
      typeof value.asset_code !== "string" ||
      !ASSET_CODE_PATTERN.test(value.asset_code) ||
      value.asset_code.length > maximumCodeLength ||
      !isValidStellarPublicKey(value.asset_issuer)
    ) {
      return { ok: false, details: `Payment operation at index ${index} had an invalid issued asset.` };
    }
    asset = {
      type: "issued",
      code: value.asset_code,
      issuer: value.asset_issuer,
    };
  } else {
    return { ok: false, details: `Payment operation at index ${index} had an unsupported asset type.` };
  }

  return {
    ok: true,
    kind: "payment",
    value: {
      id: value.id,
      source: value.from,
      destination,
      amountStroops: amount.value.minorUnits,
      asset,
    },
  };
}

function assetsEqual(left: TestnetPaymentAsset, right: TestnetPaymentAsset): boolean {
  if (left.type !== right.type || left.code !== right.code) return false;
  return left.type === "native" ||
    (right.type === "issued" && left.issuer === right.issuer);
}

function operationMismatches(
  operation: ParsedPaymentOperation,
  expected: ExpectedTestnetPayment
): PaymentMismatchField[] {
  const mismatches: PaymentMismatchField[] = [];
  if (operation.source !== expected.source) mismatches.push("source");
  if (operation.destination !== expected.destination) mismatches.push("destination");
  if (operation.amountStroops !== expected.amountStroops) mismatches.push("amount");
  if (!assetsEqual(operation.asset, expected.asset)) mismatches.push("asset");
  return mismatches;
}

function memosEqual(left: PaymentMemo | null, right: PaymentMemo | null): boolean {
  return left === null || right === null ? left === right : left.type === right.type && left.value === right.value;
}

export interface VerifyTestnetPaymentOptions {
  client?: TestnetHorizonVerificationClient;
  signal?: AbortSignal;
  now?: () => Date;
}

/** Options for `verifyTestnetPaymentWithTimeout`: a Horizon `client`, an abort `signal`, a clock `now` for tests, and the time limit. */
export interface VerifyTestnetPaymentWithTimeoutOptions
  extends VerifyTestnetPaymentOptions {
  /** Whole milliseconds above zero. Defaults to `DEFAULT_VERIFICATION_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/**
 * Runs the existing verifier with one bounded signal. Callers may also abort
 * the request when form, wallet, network, or component context changes.
 */
export async function verifyTestnetPaymentWithTimeout(
  expected: ExpectedTestnetPayment,
  options: VerifyTestnetPaymentWithTimeoutOptions = {}
): Promise<TestnetPaymentVerificationResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_VERIFICATION_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    return {
      status: "invalid_request",
      network: "testnet",
      issues: ["Verification timeout must be a positive number of milliseconds."],
      message: "Payment verification request was invalid and no Horizon lookup was made.",
    };
  }

  if (options.signal?.aborted) {
    return {
      status: "unavailable",
      network: "testnet",
      transactionHash: expected.transactionHash,
      stage: "transaction",
      details: options.signal.reason instanceof Error
        ? options.signal.reason.message
        : "Verification request was cancelled.",
      message: "Verification was cancelled before trusted evidence could be applied.",
    };
  }

  const controller = new AbortController();
  type Completion =
    | { kind: "result"; result: TestnetPaymentVerificationResult }
    | { kind: "rejected"; error: unknown }
    | { kind: "timeout" }
    | { kind: "cancelled"; reason: unknown };

  let finishBoundary: (completion: Completion) => void = () => undefined;
  const boundary = new Promise<Completion>((resolve) => {
    finishBoundary = resolve;
  });
  const abortFromCaller = () => {
    const reason = options.signal?.reason;
    controller.abort(reason);
    finishBoundary({ kind: "cancelled", reason });
  };
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });

  const timer = setTimeout(() => {
    controller.abort(new DOMException("Verification request timed out.", "TimeoutError"));
    finishBoundary({ kind: "timeout" });
  }, timeoutMs);

  // Attach both handlers before racing. If the boundary wins, a late verifier
  // resolution or rejection is deliberately consumed and cannot affect UI state
  // or become an unhandled rejection.
  const verification: Promise<Completion> = verifyTestnetPayment(expected, {
    client: options.client,
    now: options.now,
    signal: controller.signal,
  }).then(
    (result) => ({ kind: "result", result }),
    (error: unknown) => ({ kind: "rejected", error })
  );

  try {
    const completion = await Promise.race([verification, boundary]);
    if (completion.kind === "timeout") {
      return {
        status: "unavailable",
        network: "testnet",
        transactionHash: expected.transactionHash,
        stage: "transaction",
        details: `Request timed out after ${timeoutMs}ms.`,
        message: "Stellar Testnet Horizon did not respond before the verification timeout.",
      };
    }
    if (completion.kind === "cancelled") {
      return {
        status: "unavailable",
        network: "testnet",
        transactionHash: expected.transactionHash,
        stage: "transaction",
        details: completion.reason instanceof Error
          ? completion.reason.message
          : "Verification request was cancelled.",
        message: "Verification was cancelled before trusted evidence could be applied.",
      };
    }
    if (completion.kind === "rejected") {
      return {
        status: "unavailable",
        network: "testnet",
        transactionHash: expected.transactionHash,
        stage: "transaction",
        details: completion.error instanceof Error
          ? completion.error.message
          : String(completion.error),
        message: "Could not complete the Stellar Testnet Horizon verification.",
      };
    }
    return completion.result;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}

/**
 * Verifies one expected classic payment against independent Horizon evidence.
 * `not_found` is intentionally not called failed or settled: ingestion may be
 * pending, the hash may be absent, or the transaction may never have landed.
 */
export async function verifyTestnetPayment(
  expectedInput: ExpectedTestnetPayment,
  options: VerifyTestnetPaymentOptions = {}
): Promise<TestnetPaymentVerificationResult> {
  const issues = validateExpectedPayment(expectedInput);
  if (issues.length > 0) {
    return {
      status: "invalid_request",
      network: "testnet",
      issues,
      message: "Payment verification request was invalid and no Horizon lookup was made.",
    };
  }

  const expected: ExpectedTestnetPayment = {
    ...expectedInput,
    transactionHash: expectedInput.transactionHash.toLowerCase(),
  };
  const client = options.client ?? createTestnetHorizonVerificationClient();

  const clientIssues: string[] = [];
  if (client.horizonUrl !== STELLAR_TESTNET_HORIZON_URL) {
    clientIssues.push("Horizon client URL did not match the official Stellar Testnet endpoint.");
  }
  if (client.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE) {
    clientIssues.push("Horizon client network passphrase did not match Stellar Testnet.");
  }
  if (clientIssues.length > 0) {
    return {
      status: "invalid_request",
      network: "testnet",
      issues: clientIssues,
      message: "Payment verification refused a client outside the official Stellar Testnet boundary.",
    };
  }

  let transactionResponse: Response;
  try {
    transactionResponse = await client.getTransaction(expected.transactionHash, options.signal);
  } catch (error) {
    return {
      status: "unavailable",
      network: "testnet",
      transactionHash: expected.transactionHash,
      stage: "transaction",
      details: error instanceof Error ? error.message : String(error),
      message: "Could not reach Stellar Testnet Horizon for transaction evidence.",
    };
  }

  if (transactionResponse.status === 404) {
    return {
      status: "not_found",
      network: "testnet",
      transactionHash: expected.transactionHash,
      message: "The transaction is not currently recorded by Testnet Horizon; it may be pending or absent.",
    };
  }
  if (!transactionResponse.ok) {
    return {
      status: "unavailable",
      network: "testnet",
      transactionHash: expected.transactionHash,
      stage: "transaction",
      httpStatus: transactionResponse.status,
      message: `Testnet Horizon could not provide transaction evidence (HTTP ${transactionResponse.status}).`,
    };
  }

  const transactionJson = await readJson(
    transactionResponse,
    expected.transactionHash,
    "transaction"
  );
  if (!transactionJson.ok) return transactionJson.result;
  const transaction = parseTransaction(transactionJson.payload, expected.transactionHash);
  if (!transaction.ok) {
    return malformed(expected.transactionHash, "transaction", transaction.details);
  }
  if (!transaction.value.successful) {
    return {
      status: "failed",
      network: "testnet",
      transactionHash: expected.transactionHash,
      ledger: transaction.value.ledger,
      message: "Testnet Horizon recorded this transaction as failed; no payment is verified.",
    };
  }

  let operationsResponse: Response;
  try {
    operationsResponse = await client.getOperations(expected.transactionHash, options.signal);
  } catch (error) {
    return {
      status: "unavailable",
      network: "testnet",
      transactionHash: expected.transactionHash,
      stage: "operations",
      details: error instanceof Error ? error.message : String(error),
      message: "Could not reach Stellar Testnet Horizon for operation evidence.",
    };
  }
  if (!operationsResponse.ok) {
    return {
      status: "unavailable",
      network: "testnet",
      transactionHash: expected.transactionHash,
      stage: "operations",
      httpStatus: operationsResponse.status,
      message: `Testnet Horizon could not provide operation evidence (HTTP ${operationsResponse.status}).`,
    };
  }

  const operationsJson = await readJson(
    operationsResponse,
    expected.transactionHash,
    "operations"
  );
  if (!operationsJson.ok) return operationsJson.result;
  if (!isRecord(operationsJson.payload) || !isRecord(operationsJson.payload._embedded)) {
    return malformed(expected.transactionHash, "operations", "Expected an _embedded object.");
  }
  const records = operationsJson.payload._embedded.records;
  if (!Array.isArray(records)) {
    return malformed(expected.transactionHash, "operations", "Expected an operations records array.");
  }
  if (records.length !== transaction.value.operationCount) {
    return malformed(
      expected.transactionHash,
      "operations",
      `Expected ${transaction.value.operationCount} operation records, received ${records.length}.`
    );
  }

  const expectedType = expectedInput.operationType ?? "payment";
  const payments: ParsedPaymentOperation[] = [];
  const creations: ParsedPaymentOperation[] = [];
  let sawOtherOperation = false;
  for (const [index, record] of records.entries()) {
    const parsed = parsePaymentOperation(record, expected.transactionHash, index);
    if (!parsed.ok) return malformed(expected.transactionHash, "operations", parsed.details);
    if (parsed.kind === "payment") payments.push(parsed.value);
    else if (parsed.kind === "create_account") creations.push(parsed.value);
    else sawOtherOperation = true;
  }

  const candidates = expectedType === "create_account" ? creations : payments;
  const wrongType = expectedType === "create_account" ? payments : creations;
  for (const payment of candidates) {
    if (operationMismatches(payment, expected).length !== 0 ||
      (Object.hasOwn(expected, "memo") && !memosEqual(transaction.value.memo, expected.memo ?? null))) continue;

    const evidence: VerifiedTestnetPaymentEvidence = Object.freeze({
      network: "testnet",
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      horizonUrl: client.horizonUrl,
      transactionHash: transaction.value.hash,
      ledger: transaction.value.ledger,
      ledgerClosedAt: transaction.value.createdAt,
      operationId: payment.id,
      operationType: expectedType,
      source: payment.source,
      destination: payment.destination,
      amountStroops: payment.amountStroops.toString(),
      asset: Object.freeze({ ...payment.asset }),
      memo: transaction.value.memo === null ? null : Object.freeze({ ...transaction.value.memo }),
      verifiedAt: (options.now ?? (() => new Date()))().toISOString(),
    });
    trustedEvidence.add(evidence);
    return { status: "verified", evidence };
  }

  const mismatches = new Set<PaymentMismatchField>();
  if (candidates.length === 0 || sawOtherOperation || wrongType.length > 0) mismatches.add("operation_type");
  for (const payment of candidates) {
    for (const mismatch of operationMismatches(payment, expected)) mismatches.add(mismatch);
  }
  if (Object.hasOwn(expected, "memo") && !memosEqual(transaction.value.memo, expected.memo ?? null)) mismatches.add("memo");

  return {
    status: "mismatched",
    network: "testnet",
    transactionHash: expected.transactionHash,
    ledger: transaction.value.ledger,
    mismatches: [...mismatches],
    paymentOperationCount: payments.length,
    message: expectedType === "payment"
      ? "The transaction succeeded, but no classic payment operation exactly matched the expectation."
      : "The transaction succeeded, but no account creation operation exactly matched the expectation.",
  };
}

export interface ExpectedTestnetPaymentBatch {
  network: "testnet";
  transactionHash: string;
  source: string;
  rows: Array<Omit<ExpectedTestnetPayment, "network" | "transactionHash" | "source">>;
}

export type TestnetPaymentBatchVerificationResult =
  | { status: "verified"; transactionHash: string; ledger: number; evidence: VerifiedTestnetPaymentEvidence[] }
  | { status: "failed" | "not_found" | "unavailable" | "malformed" | "invalid_request"; transactionHash: string; message: string; details?: string }
  | { status: "mismatched"; transactionHash: string; ledger: number; rowIndexes: number[]; message: string };

/** Verifies a whole batch as a one-to-one multiset of successful classic payment operations. */
export async function verifyTestnetPaymentBatch(
  input: ExpectedTestnetPaymentBatch,
  options: VerifyTestnetPaymentOptions = {},
): Promise<TestnetPaymentBatchVerificationResult> {
  const transactionHash = typeof input?.transactionHash === "string" ? input.transactionHash.toLowerCase() : "";
  const invalid = (message: string): TestnetPaymentBatchVerificationResult => ({ status: "invalid_request", transactionHash, message });
  if (input?.network !== "testnet" || !TRANSACTION_HASH_PATTERN.test(transactionHash) || !isValidStellarPublicKey(input.source) || !Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > 100) return invalid("Batch verification requires a Testnet hash, valid source and 1–100 expected rows.");
  for (const [index, row] of input.rows.entries()) {
    const issues = validateExpectedPayment({ network: "testnet", transactionHash, source: input.source, ...row });
    if (issues.length) return invalid(`Expected batch row ${index + 1} is invalid: ${issues.join(" ")}`);
  }
  const client = options.client ?? createTestnetHorizonVerificationClient();
  if (client.horizonUrl !== STELLAR_TESTNET_HORIZON_URL || client.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE) return invalid("Batch verifier client is outside the official Stellar Testnet boundary.");
  let transactionResponse: Response;
  try { transactionResponse = await client.getTransaction(transactionHash, options.signal); }
  catch (error) { return { status: "unavailable", transactionHash, message: "Could not reach Testnet Horizon for batch transaction evidence.", details: error instanceof Error ? error.message : String(error) }; }
  if (transactionResponse.status === 404) return { status: "not_found", transactionHash, message: "Batch transaction is not currently recorded by Testnet Horizon." };
  if (!transactionResponse.ok) return { status: "unavailable", transactionHash, message: `Testnet Horizon returned HTTP ${transactionResponse.status} for the batch transaction.` };
  const txJson = await readJson(transactionResponse, transactionHash, "transaction");
  if (!txJson.ok) return { status: "malformed", transactionHash, message: "Horizon transaction response was malformed.", details: txJson.result.status === "malformed" ? txJson.result.details : undefined };
  const tx = parseTransaction(txJson.payload, transactionHash);
  if (!tx.ok) return { status: "malformed", transactionHash, message: tx.details };
  if (tx.value.source !== input.source) return { status: "mismatched", transactionHash, ledger: tx.value.ledger, rowIndexes: input.rows.map((_, index) => index), message: "Transaction source does not match the reviewed batch payer." };
  if (!tx.value.successful) return { status: "failed", transactionHash, message: "Testnet recorded the batch transaction as failed; no row is verified." };
  let operationsResponse: Response;
  try { operationsResponse = await client.getOperations(transactionHash, options.signal); }
  catch (error) { return { status: "unavailable", transactionHash, message: "Could not read batch operation evidence.", details: error instanceof Error ? error.message : String(error) }; }
  if (!operationsResponse.ok) return { status: "unavailable", transactionHash, message: `Testnet Horizon returned HTTP ${operationsResponse.status} for batch operations.` };
  const operationsJson = await readJson(operationsResponse, transactionHash, "operations");
  if (!operationsJson.ok) return { status: "malformed", transactionHash, message: "Horizon operation response was malformed.", details: operationsJson.result.status === "malformed" ? operationsJson.result.details : undefined };
  if (!isRecord(operationsJson.payload) || !isRecord(operationsJson.payload._embedded) || !Array.isArray(operationsJson.payload._embedded.records)) return { status: "malformed", transactionHash, message: "Horizon batch operation records were malformed." };
  const records = operationsJson.payload._embedded.records;
  if (records.length !== tx.value.operationCount || tx.value.operationCount !== input.rows.length) return { status: "mismatched", transactionHash, ledger: tx.value.ledger, rowIndexes: input.rows.map((_, index) => index), message: "The transaction operation count does not equal the reviewed batch row count." };
  const ids = records.map(item => isRecord(item) ? item.id : undefined);
  if (new Set(ids).size !== records.length) return { status: "malformed", transactionHash, message: "Duplicate operation identities are not distinct batch evidence." };
  const payments: ParsedPaymentOperation[] = [];
  for (const [index, item] of records.entries()) {
    const parsed = parsePaymentOperation(item, transactionHash, index);
    if (!parsed.ok) return { status: "malformed", transactionHash, message: parsed.details };
    if (parsed.kind !== "payment") return { status: "mismatched", transactionHash, ledger: tx.value.ledger, rowIndexes: input.rows.map((_, rowIndex) => rowIndex), message: "Batch transaction contains a non-payment operation." };
    payments.push(parsed.value);
  }
  const unused = new Set(payments.map((_, index) => index));
  const matched: Array<{ row: ExpectedTestnetPaymentBatch["rows"][number]; payment: ParsedPaymentOperation }> = [];
  const missing: number[] = [];
  for (const [rowIndex, row] of input.rows.entries()) {
    const expected = { network: "testnet" as const, transactionHash, source: input.source, ...row };
    const found = [...unused].find((paymentIndex) => operationMismatches(payments[paymentIndex], expected).length === 0);
    if (found === undefined) missing.push(rowIndex);
    else { unused.delete(found); matched.push({ row, payment: payments[found] }); }
  }
  if (missing.length || unused.size) return { status: "mismatched", transactionHash, ledger: tx.value.ledger, rowIndexes: missing.length ? missing : [...unused], message: "One or more expected rows were missing, changed or duplicated by extra payment operations." };
  const evidence = matched.map(({ payment }) => {
    const value: VerifiedTestnetPaymentEvidence = Object.freeze({ network: "testnet", networkPassphrase: STELLAR_TESTNET_PASSPHRASE, horizonUrl: client.horizonUrl, transactionHash: tx.value.hash, ledger: tx.value.ledger, ledgerClosedAt: tx.value.createdAt, operationId: payment.id, operationType: "payment", source: payment.source, destination: payment.destination, amountStroops: payment.amountStroops.toString(), asset: Object.freeze({ ...payment.asset }), memo: tx.value.memo === null ? null : Object.freeze({ ...tx.value.memo }), verifiedAt: (options.now ?? (() => new Date()))().toISOString() });
    trustedEvidence.add(value);
    return value;
  });
  return { status: "verified", transactionHash, ledger: tx.value.ledger, evidence };
}

function expectedFingerprint(expected: ExpectedTestnetPayment): string {
  const asset = expected.asset.type === "native"
    ? "native:XLM"
    : `issued:${expected.asset.code}:${expected.asset.issuer}`;
  return [
    expected.network,
    expected.transactionHash.toLowerCase(),
    expected.source,
    expected.destination,
    expected.amountStroops.toString(),
    expected.memo === undefined ? "unconstrained" : JSON.stringify(expected.memo),
    asset,
  ].join("|");
}

/** Guards UI callers from applying a response after account or intent changes. */
export class LatestPaymentVerificationRequest {
  private sequence = 0;
  private fingerprint: string | null = null;

  begin(expected: ExpectedTestnetPayment): number {
    this.sequence += 1;
    this.fingerprint = expectedFingerprint(expected);
    return this.sequence;
  }

  isCurrent(token: number, expected: ExpectedTestnetPayment): boolean {
    return token === this.sequence && this.fingerprint === expectedFingerprint(expected);
  }

  invalidate(): void {
    this.sequence += 1;
    this.fingerprint = null;
  }
}
