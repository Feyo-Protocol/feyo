import { isSavedAttemptFromBeforeReset } from "./testnet-reset";
import {
  Account,
  Asset,
  Claimant,
  Keypair,
  Operation,
  Transaction,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import type { PaymentAsset } from "../payments/intent";
import { parsePaymentAmount } from "../payments/money";
import type { WalletProvider, WalletState } from "../../wallet/types";
import { isValidStellarPublicKey } from "./address";
import { hasOtherTestnetAttempt, refundableAttemptStorageKey } from "./attempt-keys";
import {
  CLAIMABLE_ID,
  parseClaimableBalance,
  type ClaimableAsset,
  type ClaimableBalance,
} from "./claimable-balances";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "./network";
import {
  DEFAULT_PREVIEW_VALIDITY_SECONDS,
  MAX_PREVIEW_FEE_STROOPS,
  samePaymentAsset,
} from "./payment-preview";
import { paymentSignerError } from "./signers";
import { readTestnetSourceSequence } from "./source-sequence";
import { calculateSpendableXlm, formatStroopsAsXlm } from "./spendable-xlm";
import {
  inspectTransactionXdr,
  type TransactionInspection,
} from "./transaction-inspector";

/**
 * Refundable Testnet payments built with `Operation.createClaimableBalance`.
 *
 * Exactly two claimants are supported:
 *   1. Recipient: can claim strictly BEFORE the deadline (`absBefore`).
 *   2. Sender: can take back AT OR AFTER the deadline (`not(absBefore)`).
 *
 * The recipient can still claim until the deadline — this flow never calls a
 * waiting payment "cancelled". Stellar evaluates deadlines against ledger close
 * time, not the user's device clock.
 */

const DEFAULT_TIMEOUT_MS = 10_000;
const MIN_DEADLINE_LEAD_SECONDS = 60;
const MAX_DEADLINE_LEAD_SECONDS = 5 * 365 * 24 * 60 * 60;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;
const SEQUENCE_PATTERN = /^(?:0|[1-9]\d{0,18})$/;
const STROOP_PATTERN = /^[1-9]\d{0,18}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const MAX_SENT_RECORDS = 50;

export const REFUNDABLE_SENT_STORAGE_PREFIX = "feyo.testnet.refundable-sent.v1.";
export const refundableSentStorageKey = (source: string) =>
  `${REFUNDABLE_SENT_STORAGE_PREFIX}${source}`;

export interface RefundablePaymentInput {
  readonly recipient: string;
  readonly asset: PaymentAsset;
  readonly amount: string;
  /** Unix epoch seconds at which recipient claim window ends and sender reclaim begins. */
  readonly deadlineEpoch: string;
}

export interface DecodedUnsignedRefundablePayment {
  readonly network: "testnet";
  readonly networkPassphrase: string;
  readonly source: string;
  readonly recipient: string;
  readonly asset: PaymentAsset;
  readonly amount: string;
  readonly amountStroops: string;
  readonly deadlineEpoch: string;
  readonly feeStroops: string;
  readonly sequence: string;
  readonly minTime: string;
  readonly maxTime: string;
  readonly signatureCount: 0;
}

export interface UnsignedRefundablePaymentPreview
  extends DecodedUnsignedRefundablePayment {
  readonly unsignedXdr: string;
  readonly transactionHash: string;
  readonly sourceAccountSequence: string;
  readonly baseReserveStroops: string;
  /** 2 claimants = 2 base reserves locked on the sponsor account until claimed. */
  readonly lockedReserveStroops: string;
  readonly lockedReserveXlm: string;
  readonly spendableXlm: string;
  readonly inspection: TransactionInspection;
  readonly observedAt: string;
}

export interface ReviewedRefundablePayment {
  readonly preview: UnsignedRefundablePaymentPreview;
  readonly reviewedAt: string;
}

export interface StoredRefundableAttempt {
  readonly version: 1;
  readonly attemptId: string;
  readonly source: string;
  readonly recipient: string;
  readonly asset: PaymentAsset;
  readonly amount: string;
  readonly amountStroops: string;
  readonly deadlineEpoch: string;
  readonly feeStroops: string;
  readonly lockedReserveStroops: string;
  readonly sequence: string;
  readonly minTime: string;
  readonly maxTime: string;
  readonly transactionHash: string;
  readonly signedXdr: string;
  readonly createdAt: string;
  readonly broadcastRequested: boolean;
}

export type RefundableStatus = "waiting" | "ready_to_take_back" | "claimed";

export interface SentRefundablePayment {
  readonly balanceId: string;
  readonly transactionHash?: string;
  readonly sponsor: string;
  readonly recipient: string;
  readonly asset: ClaimableAsset;
  readonly amount: string;
  readonly deadlineEpoch: string;
  readonly createdAt: string | null;
  readonly status: RefundableStatus;
  /** Present when unclaimed on Horizon so the existing #91 claim flow can take it back. */
  readonly claimableBalance?: ClaimableBalance;
}

export interface StoredSentRefundableRecord {
  readonly balanceId: string;
  readonly transactionHash: string;
  readonly sponsor: string;
  readonly recipient: string;
  readonly asset: ClaimableAsset;
  readonly amount: string;
  readonly deadlineEpoch: string;
  readonly createdAt: string;
}

export type RefundableResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

export type RefundableAttemptOutcome =
  | {
      readonly status: "confirmed";
      readonly transactionHash: string;
      readonly ledger: number;
      readonly balanceId: string | null;
      readonly message: string;
    }
  | {
      readonly status: "failed";
      readonly transactionHash: string;
      readonly message: string;
    }
  | {
      readonly status: "expired";
      readonly transactionHash: string;
      readonly message: string;
    }
  | {
      readonly status: "pending";
      readonly transactionHash: string;
      readonly message: string;
    }
  | { readonly status: "blocked"; readonly message: string };

type ReadOptions = {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: () => Date;
};

type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** Formats a Unix epoch second in the user's local timezone alongside UTC ISO. */
export function formatDeadlineLocalAndUtc(deadlineEpoch: string | bigint): {
  local: string;
  utc: string;
} {
  const seconds = typeof deadlineEpoch === "bigint" ? deadlineEpoch : BigInt(deadlineEpoch);
  const ms = Number(seconds) * 1000;
  const date = new Date(ms);
  const utc = Number.isFinite(ms) ? date.toISOString().replace(".000Z", "Z") : String(deadlineEpoch);
  let local = utc;
  if (Number.isFinite(ms)) {
    try {
      local = new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "long",
      }).format(date);
    } catch {
      local = utc;
    }
  }
  return { local, utc };
}

function validAsset(asset: unknown): asset is PaymentAsset {
  if (!isRecord(asset)) return false;
  if (asset.type === "native") return asset.code === "XLM";
  return (
    asset.type === "issued" &&
    typeof asset.code === "string" &&
    ASSET_CODE.test(asset.code) &&
    asset.code.toUpperCase() !== "XLM" &&
    isValidStellarPublicKey(asset.issuer)
  );
}

function toClaimableAsset(asset: PaymentAsset): ClaimableAsset {
  return asset.type === "native"
    ? { type: "native", code: "XLM" }
    : { type: "issued", code: asset.code, issuer: asset.issuer };
}

async function fetchJson(
  path: string,
  options: ReadOptions,
  signedXdr?: string,
): Promise<{ status: number; body: unknown }> {
  if (options.signal?.aborted) throw new Error("Cancelled");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Request timed out"));
      }, timeoutMs);
    });
    return await Promise.race([
      deadline,
      (async () => {
        const response = await (options.fetchImpl ?? globalThis.fetch)(
          `${STELLAR_TESTNET_HORIZON_URL}${path}`,
          {
            method: signedXdr ? "POST" : "GET",
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
            headers: signedXdr
              ? {
                  "Content-Type": "application/x-www-form-urlencoded",
                  Accept: "application/json",
                }
              : { Accept: "application/json" },
            body: signedXdr ? new URLSearchParams({ tx: signedXdr }) : undefined,
          },
        );
        return {
          status: response.status,
          body: response.ok ? await response.json() : null,
        };
      })(),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    controller.abort();
  }
}

function readBeforeEpoch(predicate: xdr.ClaimPredicate): string | null {
  if (predicate.type !== "claimPredicateBeforeAbsoluteTime") return null;
  const value = String(predicate.absBefore);
  return /^[1-9]\d{0,15}$/.test(value) ? value : null;
}

function readNotBeforeEpoch(predicate: xdr.ClaimPredicate): string | null {
  if (predicate.type !== "claimPredicateNot") return null;
  const inner = predicate.notPredicate;
  if (!inner) return null;
  return readBeforeEpoch(inner);
}

/**
 * Decodes an unsigned XDR envelope and verifies that it is a single Testnet
 * `createClaimableBalance` operation with exactly two claimants:
 *   - recipient with a `before` absolute-time predicate
 *   - sender with a `not before` absolute-time predicate at the exact same deadline
 */
export function decodeUnsignedRefundablePaymentXdr(
  unsignedXdr: string,
): RefundableResult<DecodedUnsignedRefundablePayment> {
  if (typeof unsignedXdr !== "string" || unsignedXdr.length === 0 || unsignedXdr.length > 20_000) {
    return { ok: false, message: "Unsigned XDR must be a non-empty base64 string." };
  }
  let decoded: unknown;
  try {
    decoded = TransactionBuilder.fromXDR(unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  } catch {
    return { ok: false, message: "XDR could not be decoded as a Testnet transaction." };
  }
  if (!(decoded instanceof Transaction)) {
    return { ok: false, message: "Fee-bump transactions are not supported." };
  }
  if (decoded.signatures.length !== 0) {
    return { ok: false, message: "Unsigned preview must not contain signatures." };
  }
  if (!isValidStellarPublicKey(decoded.source)) {
    return { ok: false, message: "Source must be a valid G-address." };
  }
  if (decoded.operations.length !== 1) {
    return { ok: false, message: "Refundable payment must contain exactly one operation." };
  }
  const op = decoded.operations[0];
  if (op.type !== "createClaimableBalance" || op.source !== undefined) {
    return { ok: false, message: "Operation must be a createClaimableBalance with no operation source." };
  }
  if (!Array.isArray(op.claimants) || op.claimants.length !== 2) {
    return { ok: false, message: "Refundable payment must have exactly two claimants (recipient and sender)." };
  }

  const [first, second] = op.claimants;
  if (!first.predicate || !second.predicate) {
    return { ok: false, message: "Claimant predicates could not be decoded." };
  }

  const senderIsSecond =
    second.destination === decoded.source && first.destination !== decoded.source;
  const recipientClaimant = senderIsSecond ? first : second;
  const senderClaimant = senderIsSecond ? second : first;
  if (
    senderClaimant.destination !== decoded.source ||
    !isValidStellarPublicKey(recipientClaimant.destination) ||
    recipientClaimant.destination === decoded.source
  ) {
    return { ok: false, message: "Claimants must be the recipient and the sender as distinct G-addresses." };
  }

  const recipientBefore = readBeforeEpoch(recipientClaimant.predicate);
  const senderNotBefore = readNotBeforeEpoch(senderClaimant.predicate);
  if (!recipientBefore || !senderNotBefore || recipientBefore !== senderNotBefore) {
    return {
      ok: false,
      message:
        "Claim conditions must give the recipient a 'before' condition and the sender a matching 'not before' condition.",
    };
  }

  const asset: PaymentAsset = op.asset.isNative()
    ? { type: "native", code: "XLM" }
    : { type: "issued", code: op.asset.getCode(), issuer: op.asset.getIssuer() ?? "" };
  if (!validAsset(asset)) {
    return { ok: false, message: "Decoded asset is not valid." };
  }
  const amount = parsePaymentAmount(op.amount);
  if (!amount.ok) {
    return { ok: false, message: amount.error.message };
  }
  if (
    !decoded.timeBounds ||
    !/^\d+$/.test(decoded.timeBounds.minTime) ||
    !/^[1-9]\d*$/.test(decoded.timeBounds.maxTime) ||
    BigInt(decoded.timeBounds.maxTime) <= BigInt(decoded.timeBounds.minTime)
  ) {
    return { ok: false, message: "Transaction must have valid finite time bounds." };
  }
  if (!STROOP_PATTERN.test(decoded.fee) || !SEQUENCE_PATTERN.test(decoded.sequence)) {
    return { ok: false, message: "Invalid transaction fee or sequence." };
  }

  return {
    ok: true,
    value: {
      network: "testnet",
      networkPassphrase: decoded.networkPassphrase,
      source: decoded.source,
      recipient: recipientClaimant.destination,
      asset,
      amount: amount.value.value,
      amountStroops: amount.value.minorUnits.toString(),
      deadlineEpoch: recipientBefore,
      feeStroops: decoded.fee,
      sequence: decoded.sequence,
      minTime: decoded.timeBounds.minTime,
      maxTime: decoded.timeBounds.maxTime,
      signatureCount: 0,
    },
  };
}

/**
 * Builds an unsigned refundable claimable-balance transaction preview on Stellar Testnet.
 * Calculates and surfaces the 2-base-reserve lock before signing, verifies source spendable
 * XLM / issued balance, decodes the built XDR, and runs the transaction inspector on it.
 */
export async function buildUnsignedRefundablePaymentPreview(
  sourceInput: string,
  input: RefundablePaymentInput,
  options: ReadOptions = {},
): Promise<RefundableResult<UnsignedRefundablePaymentPreview>> {
  const source = typeof sourceInput === "string" ? sourceInput.trim() : "";
  const recipient = typeof input.recipient === "string" ? input.recipient.trim() : "";
  if (!isValidStellarPublicKey(source)) {
    return { ok: false, message: "Connect a Stellar Testnet wallet with a valid G-address." };
  }
  if (!isValidStellarPublicKey(recipient)) {
    return {
      ok: false,
      message: "Enter a valid Stellar G-address for the recipient (muxed M-addresses cannot be claimants).",
    };
  }
  if (source === recipient) {
    return { ok: false, message: "Recipient must be a different account from the sender." };
  }
  if (!validAsset(input.asset)) {
    return { ok: false, message: "Choose native XLM or an issued asset with an exact code and valid issuer." };
  }
  if (
    input.asset.type === "issued" &&
    (source === input.asset.issuer || recipient === input.asset.issuer)
  ) {
    return { ok: false, message: "Use non-issuer sender and recipient accounts for issued-asset refundable payments." };
  }
  const amount = parsePaymentAmount(input.amount);
  if (!amount.ok) return { ok: false, message: amount.error.message };

  if (typeof input.deadlineEpoch !== "string" || !/^[1-9]\d{0,15}$/.test(input.deadlineEpoch)) {
    return { ok: false, message: "Choose a valid future date and time for the claim deadline." };
  }
  const nowDate = (options.now ?? (() => new Date()))();
  const nowSec = BigInt(Math.floor(nowDate.getTime() / 1000));
  const deadlineSec = BigInt(input.deadlineEpoch);
  if (deadlineSec < nowSec + BigInt(MIN_DEADLINE_LEAD_SECONDS)) {
    return {
      ok: false,
      message: "The claim deadline must be at least 1 minute in the future.",
    };
  }
  if (deadlineSec > nowSec + BigInt(MAX_DEADLINE_LEAD_SECONDS)) {
    return {
      ok: false,
      message: "The claim deadline must be within 5 years.",
    };
  }

  try {
    const [accountRes, feeRes, ledgerRes] = await Promise.all([
      fetchJson(`/accounts/${encodeURIComponent(source)}`, options),
      fetchJson("/fee_stats", options),
      fetchJson("/ledgers?order=desc&limit=1", options),
    ]);
    if (accountRes.status === 404) {
      return {
        ok: false,
        message: "The connected source account does not exist on Stellar Testnet. Fund it first.",
      };
    }
    if (
      accountRes.status !== 200 ||
      !isRecord(accountRes.body) ||
      accountRes.body.account_id !== source ||
      !Array.isArray(accountRes.body.balances) ||
      typeof accountRes.body.sequence !== "string" ||
      !SEQUENCE_PATTERN.test(accountRes.body.sequence)
    ) {
      return { ok: false, message: "Could not read the source account from Testnet Horizon." };
    }
    const signerError = paymentSignerError(accountRes.body, source);
    if (signerError) return { ok: false, message: signerError };

    if (
      feeRes.status !== 200 ||
      !isRecord(feeRes.body) ||
      !isRecord(feeRes.body.fee_charged) ||
      typeof feeRes.body.last_ledger_base_fee !== "string" ||
      !STROOP_PATTERN.test(feeRes.body.last_ledger_base_fee) ||
      typeof feeRes.body.fee_charged.p70 !== "string" ||
      !STROOP_PATTERN.test(feeRes.body.fee_charged.p70)
    ) {
      return { ok: false, message: "Could not read current Testnet fees." };
    }
    let fee = BigInt(feeRes.body.fee_charged.p70);
    if (fee < BigInt(feeRes.body.last_ledger_base_fee)) {
      fee = BigInt(feeRes.body.last_ledger_base_fee);
    }
    if (fee < BigInt(100)) fee = BigInt(100);
    if (fee > MAX_PREVIEW_FEE_STROOPS) {
      return { ok: false, message: "Current Testnet fees exceed Feyo's preview ceiling." };
    }

    const ledgerRecord =
      ledgerRes.status === 200 &&
      isRecord(ledgerRes.body) &&
      isRecord(ledgerRes.body._embedded) &&
      Array.isArray(ledgerRes.body._embedded.records) &&
      isRecord(ledgerRes.body._embedded.records[0])
        ? ledgerRes.body._embedded.records[0]
        : null;
    const baseReserveRaw = ledgerRecord?.base_reserve_in_stroops;
    const baseReserve =
      typeof baseReserveRaw === "number" && Number.isSafeInteger(baseReserveRaw) && baseReserveRaw > 0
        ? BigInt(baseReserveRaw)
        : typeof baseReserveRaw === "string" && STROOP_PATTERN.test(baseReserveRaw)
          ? BigInt(baseReserveRaw)
          : null;
    if (!baseReserve) {
      return { ok: false, message: "Could not read the latest Testnet base reserve." };
    }

    // Creating a claimable balance with 2 claimants locks 2 base reserves on the sponsor account.
    const lockedReserveStroops = baseReserve * BigInt(2);
    const nativeLines = (accountRes.body.balances as unknown[]).filter(
      (line) => isRecord(line) && line.asset_type === "native",
    );
    if (nativeLines.length !== 1 || !isRecord(nativeLines[0])) {
      return { ok: false, message: "Source native XLM balance is missing." };
    }
    const spendable = calculateSpendableXlm({
      balance: nativeLines[0].balance,
      sellingLiabilities: nativeLines[0].selling_liabilities,
      subentryCount: accountRes.body.subentry_count,
      numSponsoring: accountRes.body.num_sponsoring,
      numSponsored: accountRes.body.num_sponsored,
      baseReserveInStroops: baseReserve.toString(),
    });
    if (!spendable) {
      return { ok: false, message: "Could not compute spendable XLM reserve." };
    }

    if (input.asset.type === "issued") {
      const issuedAsset = input.asset;
      const lines = (accountRes.body.balances as unknown[]).filter(
        (line) =>
          isRecord(line) &&
          line.asset_code === issuedAsset.code &&
          line.asset_issuer === issuedAsset.issuer &&
          line.asset_type ===
            (issuedAsset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12"),
      );
      if (lines.length !== 1 || !isRecord(lines[0]) || lines[0].is_authorized !== true) {
        return {
          ok: false,
          message: `The connected wallet does not hold an authorized ${issuedAsset.code} trustline for this exact issuer.`,
        };
      }
      const held = parsePaymentAmount(String(lines[0].balance ?? ""));
      const liabilities = parsePaymentAmount(String(lines[0].selling_liabilities ?? "0"));
      const availableIssued =
        (held.ok ? held.value.minorUnits : BigInt(0)) -
        (liabilities.ok ? liabilities.value.minorUnits : BigInt(0));
      if (availableIssued < amount.value.minorUnits) {
        return {
          ok: false,
          message: `Insufficient available ${issuedAsset.code} balance for this refundable payment.`,
        };
      }
    }

    const requiredXlm =
      (input.asset.type === "native" ? amount.value.minorUnits : BigInt(0)) +
      fee +
      lockedReserveStroops;
    if (spendable.spendableStroops < requiredXlm) {
      return {
        ok: false,
        message: `Not enough spendable XLM: ${formatStroopsAsXlm(spendable.spendableStroops)} XLM is spendable, but ${formatStroopsAsXlm(requiredXlm)} XLM is needed (including ${formatStroopsAsXlm(lockedReserveStroops)} XLM locked reserve for the claimable balance and network fee).`,
      };
    }

    const minTime = Number(nowSec);
    const maxTime = minTime + DEFAULT_PREVIEW_VALIDITY_SECONDS;
    const beforeDeadline = Claimant.predicateBeforeAbsoluteTime(deadlineSec.toString());
    const recipientClaimant = new Claimant(recipient, beforeDeadline);
    const senderClaimant = new Claimant(source, Claimant.predicateNot(beforeDeadline));

    const tx = new TransactionBuilder(new Account(source, accountRes.body.sequence), {
      fee: fee.toString(),
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      timebounds: { minTime, maxTime },
    })
      .addOperation(
        Operation.createClaimableBalance({
          asset:
            input.asset.type === "native"
              ? Asset.native()
              : new Asset(input.asset.code, input.asset.issuer),
          amount: amount.value.value,
          claimants: [recipientClaimant, senderClaimant],
        }),
      )
      .build();

    const unsignedXdr = tx.toXDR();
    const decoded = decodeUnsignedRefundablePaymentXdr(unsignedXdr);
    if (!decoded.ok) return decoded;
    const facts = decoded.value;
    if (
      facts.source !== source ||
      facts.recipient !== recipient ||
      !samePaymentAsset(facts.asset, input.asset) ||
      facts.amountStroops !== amount.value.minorUnits.toString() ||
      facts.deadlineEpoch !== deadlineSec.toString() ||
      facts.feeStroops !== fee.toString() ||
      facts.sequence !== (BigInt(accountRes.body.sequence) + BigInt(1)).toString()
    ) {
      return { ok: false, message: "Decoded unsigned XDR did not match the requested refundable payment." };
    }

    const inspection = inspectTransactionXdr(unsignedXdr, "testnet");
    if (!inspection.ok) {
      return { ok: false, message: inspection.message };
    }

    return {
      ok: true,
      value: Object.freeze({
        ...facts,
        unsignedXdr,
        transactionHash: hex(tx.hash()),
        sourceAccountSequence: accountRes.body.sequence,
        baseReserveStroops: baseReserve.toString(),
        lockedReserveStroops: lockedReserveStroops.toString(),
        lockedReserveXlm: formatStroopsAsXlm(lockedReserveStroops),
        spendableXlm: formatStroopsAsXlm(spendable.spendableStroops),
        inspection: inspection.value,
        observedAt: nowDate.toISOString(),
      }),
    };
  } catch (error) {
    return {
      ok: false,
      message: options.signal?.aborted
        ? "Preview cancelled."
        : `Could not prepare refundable payment: ${error instanceof Error ? error.message : "Horizon unavailable."}`,
    };
  }
}

const trustedReviews = new WeakMap<object, string>();
function reviewFingerprint(review: ReviewedRefundablePayment): string {
  return JSON.stringify({ preview: review.preview, reviewedAt: review.reviewedAt });
}

export function confirmRefundablePaymentReview(
  preview: UnsignedRefundablePaymentPreview,
  options: { acknowledged: boolean; now?: () => Date },
): RefundableResult<ReviewedRefundablePayment> {
  if (options.acknowledged !== true) {
    return { ok: false, message: "Confirm that you reviewed the claimants, deadline, reserve lock, and fee." };
  }
  const decoded = decodeUnsignedRefundablePaymentXdr(preview.unsignedXdr);
  if (
    !decoded.ok ||
    decoded.value.source !== preview.source ||
    decoded.value.recipient !== preview.recipient ||
    decoded.value.amountStroops !== preview.amountStroops ||
    decoded.value.deadlineEpoch !== preview.deadlineEpoch ||
    decoded.value.sequence !== preview.sequence ||
    decoded.value.feeStroops !== preview.feeStroops ||
    !samePaymentAsset(decoded.value.asset, preview.asset)
  ) {
    return { ok: false, message: "Reviewed preview no longer matches its unsigned XDR. Build a fresh preview." };
  }
  const nowDate = (options.now ?? (() => new Date()))();
  if (BigInt(Math.floor(nowDate.getTime() / 1000)) >= BigInt(preview.maxTime)) {
    return { ok: false, message: "This preview has expired. Build a fresh preview." };
  }
  const review = Object.freeze({ preview, reviewedAt: nowDate.toISOString() });
  trustedReviews.set(review, reviewFingerprint(review));
  return { ok: true, value: review };
}

export function isReviewedRefundablePayment(value: unknown): value is ReviewedRefundablePayment {
  return (
    typeof value === "object" &&
    value !== null &&
    trustedReviews.has(value) &&
    trustedReviews.get(value) === reviewFingerprint(value as ReviewedRefundablePayment)
  );
}

export async function signReviewedRefundablePayment(
  review: ReviewedRefundablePayment,
  provider: WalletProvider,
  getWalletState: () => WalletState,
  options: { approved?: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch; now?: () => Date } = {},
  walletName = "your wallet",
): Promise<RefundableResult<string>> {
  if (options.approved !== true) {
    return { ok: false, message: `Choose Sign in ${walletName} after reviewing the refundable payment.` };
  }
  if (!isReviewedRefundablePayment(review)) {
    return { ok: false, message: "An in-session reviewed refundable payment is required before signing." };
  }
  const { preview } = review;
  const nowDate = (options.now ?? (() => new Date()))();
  if (BigInt(Math.floor(nowDate.getTime() / 1000)) >= BigInt(preview.maxTime)) {
    return { ok: false, message: "The reviewed preview expired. Build a fresh preview." };
  }
  if (!provider.signTransaction) {
    return { ok: false, message: `${walletName} signing is unavailable.` };
  }
  const state = getWalletState();
  if (
    state.status !== "connected" ||
    state.account?.address !== preview.source ||
    state.account.network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE
  ) {
    return { ok: false, message: "Connected Testnet account changed. Build a fresh preview." };
  }
  const seqBefore = await readTestnetSourceSequence(preview.source, {
    fetchImpl: options.fetchImpl,
    signal: options.signal,
  });
  if (!seqBefore.ok || seqBefore.sequence !== preview.sourceAccountSequence) {
    return { ok: false, message: "Source sequence changed or could not be confirmed. Build a fresh preview." };
  }
  try {
    const result = await provider.signTransaction(preview.unsignedXdr, {
      address: preview.source,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
    if (options.signal?.aborted) return { ok: false, message: "Signing was cancelled." };
    if (result.error) {
      return {
        ok: false,
        message:
          result.error.code === -4
            ? `Signing was declined in ${walletName}. Nothing was submitted.`
            : `${walletName} could not sign this refundable payment.`,
      };
    }
    if (result.signerAddress !== preview.source || !result.signedTxXdr) {
      return { ok: false, message: `${walletName} returned a signature for a different account.` };
    }
    const unsigned = TransactionBuilder.fromXDR(preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
    const signed = TransactionBuilder.fromXDR(result.signedTxXdr, STELLAR_TESTNET_PASSPHRASE);
    if (
      !(unsigned instanceof Transaction) ||
      !(signed instanceof Transaction) ||
      hex(signed.hash()) !== hex(unsigned.hash()) ||
      signed.signatures.length !== 1 ||
      !Keypair.fromPublicKey(preview.source).verify(signed.hash(), signed.signatures[0].signature)
    ) {
      return { ok: false, message: `${walletName} returned a changed or invalid signed transaction.` };
    }
    return { ok: true, value: result.signedTxXdr };
  } catch {
    return { ok: false, message: `${walletName} could not sign this refundable payment.` };
  }
}

function matchesStoredAttempt(attempt: StoredRefundableAttempt): boolean {
  try {
    if (
      attempt.version !== 1 ||
      !attempt.attemptId ||
      !isValidStellarPublicKey(attempt.source) ||
      !isValidStellarPublicKey(attempt.recipient) ||
      !validAsset(attempt.asset) ||
      !HASH_PATTERN.test(attempt.transactionHash) ||
      !STROOP_PATTERN.test(attempt.amountStroops) ||
      !STROOP_PATTERN.test(attempt.feeStroops) ||
      !SEQUENCE_PATTERN.test(attempt.sequence) ||
      typeof attempt.broadcastRequested !== "boolean"
    ) {
      return false;
    }
    const signed = TransactionBuilder.fromXDR(attempt.signedXdr, STELLAR_TESTNET_PASSPHRASE);
    if (
      !(signed instanceof Transaction) ||
      signed.source !== attempt.source ||
      signed.sequence !== attempt.sequence ||
      signed.fee !== attempt.feeStroops ||
      signed.operations.length !== 1 ||
      signed.signatures.length !== 1 ||
      hex(signed.hash()) !== attempt.transactionHash
    ) {
      return false;
    }
    const op = signed.operations[0];
    if (op.type !== "createClaimableBalance" || op.claimants.length !== 2) return false;
    return Keypair.fromPublicKey(attempt.source).verify(
      signed.hash(),
      signed.signatures[0].signature,
    );
  } catch {
    return false;
  }
}

export function readRefundablePaymentAttempt(
  storage: Pick<Storage, "getItem">,
  source: string,
): { status: "empty" } | { status: "stored"; attempt: StoredRefundableAttempt } | { status: "invalid"; message: string } {
  try {
    const raw = storage.getItem(refundableAttemptStorageKey(source));
    if (raw === null) return { status: "empty" };
    if (raw.length > 30_000) {
      return { status: "invalid", message: "Stored refundable payment attempt could not be validated." };
    }
    const parsed = JSON.parse(raw) as StoredRefundableAttempt;
    if (parsed.source !== source || !matchesStoredAttempt(parsed)) {
      return { status: "invalid", message: "Stored refundable payment attempt could not be validated." };
    }
    return { status: "stored", attempt: parsed };
  } catch {
    return { status: "invalid", message: "Stored refundable payment attempt could not be read." };
  }
}

async function withAccountLock<T>(
  source: string,
  work: () => Promise<T>,
  customLock?: <R>(name: string, fn: () => Promise<R>) => Promise<R>,
): Promise<T | null> {
  const lockName = `feyo:testnet:submit:${source}`;
  if (customLock) return customLock(lockName, work);
  if (typeof navigator === "undefined" || !navigator.locks?.request) return null;
  try {
    return await navigator.locks.request(lockName, { mode: "exclusive" }, work);
  } catch {
    return null;
  }
}

export async function persistSignedRefundableAttempt(
  review: ReviewedRefundablePayment,
  signedXdr: string,
  options: {
    storage: StorageAccess;
    now?: () => Date;
    withLock?: <R>(name: string, fn: () => Promise<R>) => Promise<R>;
  },
): Promise<RefundableResult<StoredRefundableAttempt>> {
  if (!isReviewedRefundablePayment(review)) {
    return { ok: false, message: "An in-session reviewed refundable payment is required." };
  }
  const { preview } = review;
  const locked = await withAccountLock(
    preview.source,
    async (): Promise<RefundableResult<StoredRefundableAttempt>> => {
      const ownKey = refundableAttemptStorageKey(preview.source);
      if (hasOtherTestnetAttempt(options.storage, preview.source, ownKey)) {
        return {
          ok: false,
          message: "Resolve the existing saved payment or claim attempt before sending another.",
        };
      }
      const existing = readRefundablePaymentAttempt(options.storage, preview.source);
      if (existing.status === "stored" || existing.status === "invalid") {
        return {
          ok: false,
          message:
            "A refundable payment attempt is already saved for this account. Check or resolve it first to avoid sending twice.",
        };
      }
      const attempt: StoredRefundableAttempt = {
        version: 1,
        attemptId: globalThis.crypto.randomUUID(),
        source: preview.source,
        recipient: preview.recipient,
        asset: preview.asset,
        amount: preview.amount,
        amountStroops: preview.amountStroops,
        deadlineEpoch: preview.deadlineEpoch,
        feeStroops: preview.feeStroops,
        lockedReserveStroops: preview.lockedReserveStroops,
        sequence: preview.sequence,
        minTime: preview.minTime,
        maxTime: preview.maxTime,
        transactionHash: preview.transactionHash,
        signedXdr,
        createdAt: (options.now ?? (() => new Date()))().toISOString(),
        broadcastRequested: false,
      };
      if (!matchesStoredAttempt(attempt)) {
        return { ok: false, message: "The signed envelope did not match the reviewed refundable payment." };
      }
      const serialized = JSON.stringify(attempt);
      options.storage.setItem(ownKey, serialized);
      if (options.storage.getItem(ownKey) !== serialized) {
        return { ok: false, message: "Could not save the signed refundable attempt. Nothing was submitted." };
      }
      return { ok: true, value: attempt };
    },
    options.withLock,
  );
  return (
    locked ?? {
      ok: false,
      message: "This browser cannot coordinate transaction attempts across tabs. Nothing was submitted.",
    }
  );
}

async function lookupCreatedBalanceId(
  txHash: string,
  options: ReadOptions,
): Promise<string | null> {
  try {
    const effects = await fetchJson(`/transactions/${txHash}/effects?limit=20`, options);
    if (
      effects.status === 200 &&
      isRecord(effects.body) &&
      isRecord(effects.body._embedded) &&
      Array.isArray(effects.body._embedded.records)
    ) {
      for (const effect of effects.body._embedded.records) {
        if (
          isRecord(effect) &&
          effect.type === "claimable_balance_created" &&
          typeof effect.balance_id === "string" &&
          CLAIMABLE_ID.test(effect.balance_id)
        ) {
          return effect.balance_id.toLowerCase();
        }
      }
    }
  } catch {
    // Best-effort balance ID extraction; transaction confirmation still stands.
  }
  return null;
}

export async function reconcileRefundablePaymentAttempt(
  attempt: StoredRefundableAttempt,
  options: ReadOptions = {},
): Promise<RefundableAttemptOutcome> {
  if (!matchesStoredAttempt(attempt)) {
    return { status: "blocked", message: "Stored refundable payment attempt validation failed." };
  }
  try {
    const txRes = await fetchJson(`/transactions/${attempt.transactionHash}`, options);
    if (txRes.status === 200 && isRecord(txRes.body) && txRes.body.hash === attempt.transactionHash) {
      if (txRes.body.successful === true && Number.isSafeInteger(txRes.body.ledger)) {
        const balanceId = await lookupCreatedBalanceId(attempt.transactionHash, options);
        return {
          status: "confirmed",
          transactionHash: attempt.transactionHash,
          ledger: Number(txRes.body.ledger),
          balanceId,
          message: `Refundable payment confirmed in ledger ${txRes.body.ledger}. The recipient can claim until the deadline.`,
        };
      }
      if (txRes.body.successful === false) {
        return {
          status: "failed",
          transactionHash: attempt.transactionHash,
          message: "This exact transaction failed on Stellar Testnet.",
        };
      }
    }
    const nowSec = BigInt(Math.floor((options.now ?? (() => new Date()))().getTime() / 1000));
    if (txRes.status === 404 && nowSec > BigInt(attempt.maxTime)) {
      const ledgerRes = await fetchJson("/ledgers?order=desc&limit=1", options);
      const record =
        ledgerRes.status === 200 &&
        isRecord(ledgerRes.body) &&
        isRecord(ledgerRes.body._embedded) &&
        Array.isArray(ledgerRes.body._embedded.records) &&
        isRecord(ledgerRes.body._embedded.records[0])
          ? ledgerRes.body._embedded.records[0]
          : null;
      const closedMs = record && typeof record.closed_at === "string" ? Date.parse(record.closed_at) : NaN;
      if (Number.isFinite(closedMs) && BigInt(Math.floor(closedMs / 1000)) > BigInt(attempt.maxTime)) {
        return {
          status: "expired",
          transactionHash: attempt.transactionHash,
          message: "This signed refundable attempt expired without settling on Testnet.",
        };
      }
    }
  } catch {
    // Keep pending on read error.
  }
  return {
    status: "pending",
    transactionHash: attempt.transactionHash,
    message: "No confirmed ledger result yet. Check this exact hash again before doing anything else.",
  };
}

export function readSentRefundableRecords(
  storage: Pick<Storage, "getItem">,
  source: string,
): StoredSentRefundableRecord[] {
  try {
    const raw = storage.getItem(refundableSentStorageKey(source));
    if (!raw || raw.length > 100_000) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredSentRefundableRecord =>
        isRecord(item) &&
        typeof item.balanceId === "string" &&
        CLAIMABLE_ID.test(item.balanceId) &&
        typeof item.transactionHash === "string" &&
        HASH_PATTERN.test(item.transactionHash) &&
        item.sponsor === source &&
        isValidStellarPublicKey(item.recipient) &&
        typeof item.amount === "string" &&
        typeof item.deadlineEpoch === "string" &&
        /^[1-9]\d{0,15}$/.test(item.deadlineEpoch) &&
        typeof item.createdAt === "string" &&
        isRecord(item.asset) &&
        (item.asset.type === "native" ||
          (item.asset.type === "issued" &&
            typeof item.asset.code === "string" &&
            isValidStellarPublicKey(item.asset.issuer))),
    );
  } catch {
    return [];
  }
}

export function saveSentRefundableRecord(
  storage: StorageAccess,
  record: StoredSentRefundableRecord,
): void {
  try {
    const existing = readSentRefundableRecords(storage, record.sponsor).filter(
      (item) => item.balanceId !== record.balanceId,
    );
    const next = [record, ...existing].slice(0, MAX_SENT_RECORDS);
    storage.setItem(refundableSentStorageKey(record.sponsor), JSON.stringify(next));
  } catch {
    // Non-fatal local convenience list; Horizon still holds unclaimed balances.
  }
}

export async function submitPersistedRefundableAttempt(
  attempt: StoredRefundableAttempt,
  options: ReadOptions & {
    storage: StorageAccess;
    confirmWallet: () => Promise<boolean>;
    withLock?: <R>(name: string, fn: () => Promise<R>) => Promise<R>;
  },
): Promise<RefundableAttemptOutcome> {
  const locked = await withAccountLock(
    attempt.source,
    async (): Promise<RefundableAttemptOutcome> => {
      const ownKey = refundableAttemptStorageKey(attempt.source);
      const stored = readRefundablePaymentAttempt(options.storage, attempt.source);
      if (
        stored.status !== "stored" ||
        stored.attempt.attemptId !== attempt.attemptId ||
        stored.attempt.transactionHash !== attempt.transactionHash
      ) {
        return { status: "blocked", message: "The saved refundable attempt changed. Nothing was submitted." };
      }
      const existing = await reconcileRefundablePaymentAttempt(stored.attempt, options);
      if (existing.status !== "pending") return existing;
      if (isSavedAttemptFromBeforeReset(options.storage, stored.attempt.createdAt)) {
        return { status: "blocked", message: "This saved attempt is from before the reset and cannot be submitted on the new Testnet." };
      }
      if (stored.attempt.broadcastRequested) {
        return {
          status: "pending",
          transactionHash: stored.attempt.transactionHash,
          message:
            "Submission was already requested for this signed envelope. Check the exact hash instead of sending twice.",
        };
      }
      if (!(await options.confirmWallet())) {
        return { status: "blocked", message: "Active wallet account or network changed. Nothing was submitted." };
      }
      const nowSec = BigInt(Math.floor((options.now ?? (() => new Date()))().getTime() / 1000));
      if (nowSec >= BigInt(stored.attempt.maxTime)) {
        return {
          status: "pending",
          transactionHash: stored.attempt.transactionHash,
          message: "This signed envelope expired before submission. Check the hash to confirm absence before clearing.",
        };
      }
      const marked: StoredRefundableAttempt = { ...stored.attempt, broadcastRequested: true };
      options.storage.setItem(ownKey, JSON.stringify(marked));

      try {
        await fetchJson("/transactions", options, marked.signedXdr);
      } catch {
        // Reconcile below; exact hash is authoritative.
      }
      const outcome = await reconcileRefundablePaymentAttempt(marked, options);
      if (outcome.status === "confirmed" && outcome.balanceId) {
        saveSentRefundableRecord(options.storage, {
          balanceId: outcome.balanceId,
          transactionHash: marked.transactionHash,
          sponsor: marked.source,
          recipient: marked.recipient,
          asset: toClaimableAsset(marked.asset),
          amount: marked.amount,
          deadlineEpoch: marked.deadlineEpoch,
          createdAt: marked.createdAt,
        });
      }
      return outcome;
    },
    options.withLock,
  );
  return (
    locked ?? {
      status: "blocked",
      message: "This browser cannot coordinate transaction attempts across tabs.",
    }
  );
}

export async function clearResolvedRefundableAttempt(
  storage: StorageAccess,
  source: string,
  attemptId: string,
  outcome: RefundableAttemptOutcome,
  options: { withLock?: <R>(name: string, fn: () => Promise<R>) => Promise<R> } = {},
): Promise<RefundableResult<true>> {
  if (outcome.status !== "confirmed" && outcome.status !== "failed" && outcome.status !== "expired") {
    return { ok: false, message: "Only a confirmed, failed, or expired attempt can be cleared." };
  }
  const locked = await withAccountLock(
    source,
    async (): Promise<RefundableResult<true>> => {
      const stored = readRefundablePaymentAttempt(storage, source);
      if (stored.status !== "stored" || stored.attempt.attemptId !== attemptId) {
        return { ok: false, message: "Saved attempt changed. Refresh before clearing." };
      }
      if (outcome.status === "confirmed" && outcome.balanceId) {
        saveSentRefundableRecord(storage, {
          balanceId: outcome.balanceId,
          transactionHash: stored.attempt.transactionHash,
          sponsor: stored.attempt.source,
          recipient: stored.attempt.recipient,
          asset: toClaimableAsset(stored.attempt.asset),
          amount: stored.attempt.amount,
          deadlineEpoch: stored.attempt.deadlineEpoch,
          createdAt: stored.attempt.createdAt,
        });
      }
      storage.removeItem(refundableAttemptStorageKey(source));
      return { ok: true, value: true };
    },
    options.withLock,
  );
  return locked ?? { ok: false, message: "Could not acquire lock to clear attempt." };
}

function horizonAbsoluteCutoff(predicate: unknown): string | null {
  if (!isRecord(predicate)) return null;
  if (typeof predicate.abs_before_epoch === "string" && /^[1-9]\d{0,15}$/.test(predicate.abs_before_epoch)) {
    return predicate.abs_before_epoch;
  }
  if (typeof predicate.abs_before === "string") {
    if (/^[1-9]\d{0,15}$/.test(predicate.abs_before)) return predicate.abs_before;
    const ms = Date.parse(predicate.abs_before);
    if (Number.isFinite(ms) && ms > 0) return String(Math.floor(ms / 1000));
  }
  return null;
}

/** Parses one Horizon claimable-balance record sponsored by `source` as a 2-claimant refundable payment. */
export function parseSentRefundableHorizonRecord(
  row: unknown,
  source: string,
  nowSeconds: bigint,
): SentRefundablePayment | null {
  if (!isRecord(row) || row.sponsor !== source || !Array.isArray(row.claimants) || row.claimants.length !== 2) {
    return null;
  }
  const senderClaimable = parseClaimableBalance(row, source);
  if (!senderClaimable) return null;

  const senderEntry = row.claimants.find((c) => isRecord(c) && c.destination === source);
  const recipientEntry = row.claimants.find((c) => isRecord(c) && c.destination !== source);
  if (
    !isRecord(senderEntry) ||
    !isRecord(recipientEntry) ||
    typeof recipientEntry.destination !== "string" ||
    !isValidStellarPublicKey(recipientEntry.destination)
  ) {
    return null;
  }

  const recipientDeadline = horizonAbsoluteCutoff(recipientEntry.predicate);
  const senderNot =
    isRecord(senderEntry.predicate) && "not" in senderEntry.predicate
      ? horizonAbsoluteCutoff(senderEntry.predicate.not)
      : null;
  if (!recipientDeadline || !senderNot || recipientDeadline !== senderNot) return null;

  const status: RefundableStatus =
    nowSeconds >= BigInt(recipientDeadline) ? "ready_to_take_back" : "waiting";

  return {
    balanceId: senderClaimable.id,
    sponsor: source,
    recipient: recipientEntry.destination,
    asset: senderClaimable.asset,
    amount: senderClaimable.amount,
    deadlineEpoch: recipientDeadline,
    createdAt: senderClaimable.createdAt,
    status,
    claimableBalance: senderClaimable,
  };
}

/**
 * Fetches sent refundable payments for `source` from Testnet Horizon (`?sponsor=<source>`)
 * and reconciles any locally recorded sent refundable payments that are no longer unclaimed
 * on Horizon as `claimed`.
 */
export async function fetchSentRefundablePayments(
  source: string,
  options: ReadOptions & { storage?: Pick<Storage, "getItem"> } = {},
): Promise<RefundableResult<SentRefundablePayment[]>> {
  if (!isValidStellarPublicKey(source)) {
    return { ok: false, message: "Connect a valid Stellar Testnet G-address." };
  }
  const nowSeconds = BigInt(
    Math.floor((options.now ?? (() => new Date()))().getTime() / 1000),
  );
  try {
    const res = await fetchJson(
      `/claimable_balances?sponsor=${encodeURIComponent(source)}&limit=20&order=desc`,
      options,
    );
    if (
      res.status !== 200 ||
      !isRecord(res.body) ||
      !isRecord(res.body._embedded) ||
      !Array.isArray(res.body._embedded.records)
    ) {
      return { ok: false, message: "Could not load sent refundable payments from Testnet Horizon." };
    }

    const byId = new Map<string, SentRefundablePayment>();
    for (const row of res.body._embedded.records) {
      const parsed = parseSentRefundableHorizonRecord(row, source, nowSeconds);
      if (parsed) byId.set(parsed.balanceId, parsed);
    }

    const localRecords = options.storage
      ? readSentRefundableRecords(options.storage, source)
      : [];
    for (const local of localRecords) {
      const existing = byId.get(local.balanceId);
      if (existing) {
        byId.set(local.balanceId, { ...existing, transactionHash: local.transactionHash });
        continue;
      }
      // Verify absence on Horizon before marking as claimed.
      const lookup = await fetchJson(`/claimable_balances/${local.balanceId}`, options);
      if (lookup.status === 404) {
        byId.set(local.balanceId, {
          balanceId: local.balanceId,
          transactionHash: local.transactionHash,
          sponsor: local.sponsor,
          recipient: local.recipient,
          asset: local.asset,
          amount: local.amount,
          deadlineEpoch: local.deadlineEpoch,
          createdAt: local.createdAt,
          status: "claimed",
        });
      } else if (lookup.status === 200) {
        const parsed = parseSentRefundableHorizonRecord(lookup.body, source, nowSeconds);
        if (parsed) byId.set(local.balanceId, { ...parsed, transactionHash: local.transactionHash });
      }
    }

    return { ok: true, value: [...byId.values()] };
  } catch {
    return {
      ok: false,
      message: options.signal?.aborted
        ? "Lookup cancelled."
        : "Could not read sent refundable payments from Testnet Horizon.",
    };
  }
}

/**
 * Explicit take-back eligibility check. Refuses reclaiming before the deadline with a
 * clear reason in the user's timezone, noting that Stellar checks ledger close time
 * and that the recipient can still claim until the deadline.
 */
export function canTakeBackRefundablePayment(
  payment: Pick<SentRefundablePayment, "deadlineEpoch" | "status" | "claimableBalance">,
  nowSeconds: bigint,
): { readonly allowed: true } | { readonly allowed: false; readonly reason: string } {
  if (payment.status === "claimed") {
    return {
      allowed: false,
      reason: "This payment has already been claimed and can no longer be taken back.",
    };
  }
  const deadline = BigInt(payment.deadlineEpoch);
  if (nowSeconds < deadline) {
    const formatted = formatDeadlineLocalAndUtc(deadline);
    return {
      allowed: false,
      reason: `Cannot take back before ${formatted.local} (${formatted.utc}). The recipient can still claim until the deadline, and Stellar checks the time when the ledger closes, not on your device's clock.`,
    };
  }
  if (!payment.claimableBalance) {
    return {
      allowed: false,
      reason: "Refresh sent refundable payments to load the current balance before taking it back.",
    };
  }
  return { allowed: true };
}
