import { isValidStellarDestinationAddress, isValidStellarPublicKey } from "../stellar/address";
import {
  isVerifiedTestnetPaymentEvidence,
  type TestnetPaymentAsset,
} from "../stellar/payment-verification";
import {
  STELLAR_TESTNET_HORIZON_URL,
  STELLAR_TESTNET_PASSPHRASE,
} from "../stellar/network";
import { MAX_STROOPS } from "./money";
import type { PaymentMemo } from "./memo";

/** A local display model, created only from this process's trusted verifier evidence. */
export interface VerifiedTestnetReceipt {
  readonly network: "testnet";
  readonly transactionHash: string;
  readonly ledger: number;
  readonly ledgerClosedAt: string;
  readonly operationId: string;
  readonly operationType: "payment" | "create_account";
  readonly source: string;
  readonly destination: string;
  readonly amount: string;
  readonly asset: TestnetPaymentAsset;
  readonly memo: PaymentMemo | null;
  readonly verifiedAt: string;
  readonly verificationSource: typeof STELLAR_TESTNET_HORIZON_URL;
}

const trustedReceipts = new WeakSet<object>();
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const STROOPS_PATTERN = /^[1-9][0-9]*$/;

function amountFromStroops(stroops: string): string | null {
  if (!STROOPS_PATTERN.test(stroops)) return null;
  const units = BigInt(stroops);
  if (units > MAX_STROOPS) return null;
  const whole = units / BigInt(10_000_000);
  const fraction = (units % BigInt(10_000_000)).toString().padStart(7, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function createVerifiedTestnetReceipt(evidence: unknown): VerifiedTestnetReceipt | null {
  if (!isVerifiedTestnetPaymentEvidence(evidence)) return null;
  if (
    evidence.network !== "testnet" ||
    evidence.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE ||
    evidence.horizonUrl !== STELLAR_TESTNET_HORIZON_URL ||
    !HASH_PATTERN.test(evidence.transactionHash) ||
    !Number.isSafeInteger(evidence.ledger) || evidence.ledger <= 0 ||
    !isValidStellarPublicKey(evidence.source) ||
    !isValidStellarDestinationAddress(evidence.destination) ||
    !evidence.operationId ||
    (evidence.operationType !== undefined && evidence.operationType !== "payment" && evidence.operationType !== "create_account") ||
    (evidence.operationType === "create_account" && (evidence.asset.type !== "native" || !isValidStellarPublicKey(evidence.destination))) ||
    Number.isNaN(Date.parse(evidence.ledgerClosedAt)) ||
    Number.isNaN(Date.parse(evidence.verifiedAt))
  ) return null;

  const amount = amountFromStroops(evidence.amountStroops);
  if (!amount) return null;
  if (evidence.asset.type === "issued" && !isValidStellarPublicKey(evidence.asset.issuer)) return null;

  const receipt: VerifiedTestnetReceipt = Object.freeze({
    network: "testnet",
    transactionHash: evidence.transactionHash,
    ledger: evidence.ledger,
    ledgerClosedAt: evidence.ledgerClosedAt,
    operationId: evidence.operationId,
    operationType: evidence.operationType === "create_account" ? "create_account" : "payment",
    source: evidence.source,
    destination: evidence.destination,
    amount,
    asset: Object.freeze({ ...evidence.asset }),
    memo: evidence.memo === null ? null : Object.freeze({ ...evidence.memo }),
    verifiedAt: evidence.verifiedAt,
    verificationSource: STELLAR_TESTNET_HORIZON_URL,
  });
  trustedReceipts.add(receipt);
  return receipt;
}

export function isVerifiedTestnetReceipt(value: unknown): value is VerifiedTestnetReceipt {
  return typeof value === "object" && value !== null && trustedReceipts.has(value);
}

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-6)}`;
}

/** Public text copied only on request. Addresses are shortened; the full hash remains linkable. */
export function shareableTestnetReceipt(receipt: unknown): string | null {
  if (!isVerifiedTestnetReceipt(receipt)) return null;
  return [
    receipt.operationType === "create_account"
      ? "Stellar Testnet account-creation record · test assets have no monetary value"
      : "Stellar Testnet payment record · test assets have no monetary value",
    `Amount: ${receipt.amount} ${receipt.asset.code}`,
    ...(receipt.asset.type === "issued" ? [`Asset issuer: ${receipt.asset.issuer}`] : []),
    `Memo: ${receipt.memo === null ? "none" : receipt.memo.type === "text" ? `text · ${receipt.memo.value}` : `ID · ${receipt.memo.value}`}`,
    `Ledger: ${receipt.ledger}`,
    `Transaction hash: ${receipt.transactionHash}`,
    `Ledger link: https://stellar.expert/explorer/testnet/tx/${receipt.transactionHash}`,
    `Source: ${shortAddress(receipt.source)}`,
    `Destination: ${shortAddress(receipt.destination)}`,
    `Verified against Stellar Testnet Horizon: ${receipt.verifiedAt}`,
    "Check the transaction hash against the public Testnet ledger before relying on this text.",
    "Privacy: the full hash can reveal both public wallet addresses on-chain.",
  ].join("\n");
}
