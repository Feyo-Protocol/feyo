import { signerLimit } from "../lib/stellar/signers";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import {
  decodeUnsignedTestnetPaymentXdr,
  isReviewedUnsignedTestnetPayment,
  isUnsignedPaymentPreviewExpired,
  samePaymentAsset,
  type ReviewedUnsignedTestnetPayment,
} from "../lib/stellar/payment-preview";
import { readTestnetSourceSequence } from "../lib/stellar/source-sequence";
import { STELLAR_TESTNET_PASSPHRASE } from "../lib/stellar/network";
import type { WalletProvider, WalletState } from "./types";
import { decodeUnsignedTestnetPaymentBatchXdr, isReviewedUnsignedTestnetPaymentBatch, validateSignedTestnetPaymentBatch, type ReviewedUnsignedTestnetPaymentBatch } from "../lib/payments/batch";

export type SigningErrorCode =
  | "not_approved" | "not_reviewed" | "stale_preview" | "wallet_unavailable"
  | "account_changed" | "wrong_network" | "sequence_changed" | "horizon_unavailable"
  | "user_rejected" | "provider_failed" | "invalid_signature" | "cancelled";

export type SigningResult =
  | { ok: true; signedXdr: string; signed: true; submitted: false }
  | { ok: false; code: SigningErrorCode; message: string };

export interface SigningOptions {
  /** Must come from the deliberate signing action; omitted/false is rejected. */
  approved?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

function fail(code: SigningErrorCode, message: string): SigningResult {
  return { ok: false, code, message };
}

/** No wallet response or signed envelope is logged or persisted by this boundary. */
export async function signReviewedTestnetPaymentBatch(
  review: ReviewedUnsignedTestnetPaymentBatch,
  provider: WalletProvider,
  getWalletState: () => WalletState,
  options: SigningOptions = {},
  walletName = "your wallet"
): Promise<SigningResult> {
  if (options.approved !== true) return fail("not_approved", `Choose Sign in ${walletName} after reviewing every batch row.`);
  if (!isReviewedUnsignedTestnetPaymentBatch(review)) return fail("not_reviewed", "A current in-session batch review is required before signing.");
  const preview = review.preview;
  const now = options.now ?? (() => new Date());
  const decoded = decodeUnsignedTestnetPaymentBatchXdr(preview.unsignedXdr);
  if (!decoded.ok || decoded.value.source !== preview.source || decoded.value.sequence !== preview.sequence || decoded.value.feeStroops !== preview.totalFeeStroops ||
    decoded.value.rows.length !== preview.rows.length || decoded.value.rows.some((row, index) => row.destination !== preview.rows[index].destination || row.amountStroops !== preview.rows[index].amountStroops || row.asset.type !== preview.rows[index].asset.type || row.asset.code !== preview.rows[index].asset.code || (row.asset.type === "issued" && preview.rows[index].asset.type === "issued" && row.asset.issuer !== preview.rows[index].asset.issuer)) ||
    BigInt(preview.sourceAccountSequence) + BigInt(1) !== BigInt(preview.sequence) || BigInt(preview.maxTime) <= BigInt(Math.floor(now().getTime() / 1000))) return fail("stale_preview", "The reviewed batch no longer matches its unsigned transaction or has expired.");
  if (options.signal?.aborted) return fail("cancelled", "Batch signing was cancelled.");
  if (!provider.signTransaction) return fail("wallet_unavailable", `${walletName} signing is unavailable.`);
  const checkWallet = async (): Promise<SigningResult | null> => {
    const state = getWalletState();
    if (state.status !== "connected" || state.account?.address !== preview.source) return fail("account_changed", "The connected account changed. Rebuild the batch.");
    if (state.account.network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE || state.account.network.network.toUpperCase() !== "TESTNET") return fail("wrong_network", "The wallet must be on Stellar Testnet.");
    try {
      const [connection, address, network] = await Promise.all([provider.isConnected(), provider.getAddress(), provider.getNetworkDetails ? provider.getNetworkDetails() : provider.getNetwork()]);
      if (connection.error || !connection.isConnected) return fail("wallet_unavailable", `Could not confirm ${walletName} connectivity.`);
      if (address.error || address.address !== preview.source) return fail("account_changed", `The active ${walletName} account changed.`);
      if (network.error || network.network.toUpperCase() !== "TESTNET" || network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE) return fail("wrong_network", `${walletName} must be on Stellar Testnet.`);
      return null;
    } catch { return fail("wallet_unavailable", `Could not confirm the active ${walletName} account and network.`); }
  };
  const before = await checkWallet();
  if (before) return before;
  const currentSequence = await readTestnetSourceSequence(preview.source, { fetchImpl: options.fetchImpl, signal: options.signal });
  if (!currentSequence.ok) return fail(currentSequence.code === "cancelled" ? "cancelled" : "horizon_unavailable", "Could not confirm the reviewed source sequence; rebuild the batch.");
  if (currentSequence.sequence !== preview.sourceAccountSequence) return fail("sequence_changed", "The source sequence changed; rebuild the batch.");
  const active = await checkWallet();
  if (active) return active;
  try {
    const result = await provider.signTransaction(preview.unsignedXdr, { networkPassphrase: STELLAR_TESTNET_PASSPHRASE, address: preview.source });
    if (options.signal?.aborted) return fail("cancelled", "Batch signing was cancelled.");
    const after = await checkWallet();
    if (after) return after;
    if (BigInt(preview.maxTime) <= BigInt(Math.floor(now().getTime() / 1000))) return fail("stale_preview", "The reviewed batch expired during signing.");
    if (result.error) return result.error.code === -4 ? fail("user_rejected", `Signing was declined in ${walletName}.`) : fail("provider_failed", `${walletName} could not sign the reviewed batch.`);
    if (result.signerAddress !== preview.source || !result.signedTxXdr || !validateSignedTestnetPaymentBatch(preview, result.signedTxXdr)) return fail("invalid_signature", `${walletName} returned a changed batch or invalid signature.`);
    const sequenceAfter = await readTestnetSourceSequence(preview.source, { fetchImpl: options.fetchImpl, signal: options.signal });
    if (!sequenceAfter.ok || sequenceAfter.sequence !== preview.sourceAccountSequence) return fail(sequenceAfter.ok ? "sequence_changed" : "horizon_unavailable", "The source sequence changed or could not be rechecked after signing. Do not submit this batch.");
    return { ok: true, signedXdr: result.signedTxXdr, signed: true, submitted: false };
  } catch { return fail("provider_failed", `${walletName} could not sign the reviewed batch.`); }
}

export async function signReviewedTestnetPayment(
  review: ReviewedUnsignedTestnetPayment,
  provider: WalletProvider,
  getWalletState: () => WalletState,
  options: SigningOptions = {},
  walletName = "your wallet"
): Promise<SigningResult> {
  if (options.approved !== true) return fail("not_approved", `Choose Sign in ${walletName} after reviewing the payment.`);
  if (!isReviewedUnsignedTestnetPayment(review)) return fail("not_reviewed", "A current, in-session review is required before signing.");
  const preview = review.preview;
  const now = options.now ?? (() => new Date());
  const decoded = decodeUnsignedTestnetPaymentXdr(preview.unsignedXdr);
  if (!decoded.ok || decoded.value.source !== preview.source || decoded.value.destination !== preview.destination ||
    !samePaymentAsset(decoded.value.asset, preview.asset) ||
    decoded.value.amountStroops !== preview.amountStroops || decoded.value.feeStroops !== preview.feeStroops ||
    decoded.value.sequence !== preview.sequence || decoded.value.minTime !== preview.minTime ||
    decoded.value.maxTime !== preview.maxTime || preview.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE ||
    !/^(?:0|[1-9]\d{0,18})$/.test(preview.sourceAccountSequence) ||
    BigInt(preview.sourceAccountSequence) + BigInt(1) !== BigInt(preview.sequence)) {
    return fail("stale_preview", "The reviewed payment no longer matches its unsigned transaction. Build a fresh preview.");
  }
  if (isUnsignedPaymentPreviewExpired(preview, now())) return fail("stale_preview", "The reviewed payment expired. Build a fresh preview.");
  if (options.signal?.aborted) return fail("cancelled", "Signing was cancelled.");
  if (!provider.signTransaction) return fail("wallet_unavailable", `${walletName} signing is unavailable. Check the extension and try again.`);

  async function checkWallet(): Promise<SigningResult | null> {
    const state = getWalletState();
    if (state.status !== "connected" || state.account?.address !== preview.source) {
      return fail("account_changed", "The connected wallet account changed. Build a fresh preview.");
    }
    if (state.account.network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE || state.account.network.network.toUpperCase() !== "TESTNET") {
      return fail("wrong_network", `${walletName} must be on Stellar Testnet before signing.`);
    }
    try {
      const [connection, address, network] = await Promise.all([
        provider.isConnected(),
        provider.getAddress(),
        provider.getNetworkDetails ? provider.getNetworkDetails() : provider.getNetwork(),
      ]);
      if (options.signal?.aborted) return fail("cancelled", "Signing was cancelled.");
      if (connection.error || !connection.isConnected) return fail("wallet_unavailable", `${walletName} is no longer available. Reconnect the wallet and build a fresh preview.`);
      if (address.error || !address.address || address.address !== preview.source ||
        getWalletState().status !== "connected" || getWalletState().account?.address !== preview.source) {
        return fail("account_changed", `The active ${walletName} account changed. Build a fresh preview.`);
      }
      if (network.error || network.network.toUpperCase() !== "TESTNET" || network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE ||
        getWalletState().account?.network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE) {
        return fail("wrong_network", `${walletName} must be on Stellar Testnet before signing.`);
      }
      return null;
    } catch {
      return fail("wallet_unavailable", `Could not confirm the active ${walletName} account and network.`);
    }
  }

  const before = await checkWallet();
  if (before) return before;
  const sequence = await readTestnetSourceSequence(preview.source, { fetchImpl: options.fetchImpl, signal: options.signal });
  if (!sequence.ok && sequence.code === "signer_limit") return fail("horizon_unavailable", signerLimit);
  if (!sequence.ok) return fail(sequence.code === "cancelled" ? "cancelled" : "horizon_unavailable", "Could not confirm the current Testnet source sequence.");
  if (sequence.sequence !== preview.sourceAccountSequence) return fail("sequence_changed", "The source account sequence changed. Build a fresh preview.");
  if (isUnsignedPaymentPreviewExpired(preview, now())) return fail("stale_preview", "The reviewed payment expired. Build a fresh preview.");
  const immediatelyBefore = await checkWallet();
  if (immediatelyBefore) return immediatelyBefore;
  if (options.signal?.aborted) return fail("cancelled", "Signing was cancelled.");

  try {
    let cancelSigning: (() => void) | undefined;
    const cancellation = new Promise<null>((resolve) => {
      if (options.signal?.aborted) resolve(null);
      else if (options.signal) {
        cancelSigning = () => resolve(null);
        options.signal.addEventListener("abort", cancelSigning, { once: true });
      }
    });
    const signing = Promise.resolve().then(() => provider.signTransaction!(preview.unsignedXdr, {
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      address: preview.source,
    }));
    let result: Awaited<ReturnType<NonNullable<WalletProvider["signTransaction"]>>> | null;
    try {
      result = await Promise.race([signing, cancellation]);
    } finally {
      if (cancelSigning) options.signal?.removeEventListener("abort", cancelSigning);
    }
    if (!result || options.signal?.aborted) return fail("cancelled", "Signing was cancelled.");
    const after = await checkWallet();
    if (after) return after;
    if (isUnsignedPaymentPreviewExpired(preview, now())) return fail("stale_preview", "The reviewed payment expired during signing. Build a fresh preview.");
    if (result.error) {
      return result.error.code === -4
        ? fail("user_rejected", `The signing request was declined in ${walletName}. No transaction was submitted.`)
        : fail("provider_failed", `${walletName} could not sign the reviewed payment. No transaction was submitted.`);
    }
    const sequenceAfter = await readTestnetSourceSequence(preview.source, { fetchImpl: options.fetchImpl, signal: options.signal });
    if (!sequenceAfter.ok) return fail(sequenceAfter.code === "cancelled" ? "cancelled" : "horizon_unavailable", "Could not confirm the source sequence after signing.");
    if (sequenceAfter.sequence !== preview.sourceAccountSequence) return fail("sequence_changed", "The source account sequence changed during signing. Build a fresh preview.");
    if (result.signerAddress !== preview.source || !result.signedTxXdr) {
      return fail("invalid_signature", `${walletName} returned a signature for a different account or no signed transaction.`);
    }
    const unsigned = TransactionBuilder.fromXDR(preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
    const signed = TransactionBuilder.fromXDR(result.signedTxXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(unsigned instanceof Transaction) || !(signed instanceof Transaction) ||
      !signed.hash().every((byte, index) => byte === unsigned.hash()[index]) || signed.signatures.length !== 1 ||
      !Keypair.fromPublicKey(preview.source).verify(signed.hash(), signed.signatures[0].signature)) {
      return fail("invalid_signature", `${walletName} returned a changed or invalid signed transaction.`);
    }
    return { ok: true, signedXdr: result.signedTxXdr, signed: true, submitted: false };
  } catch {
    return fail("provider_failed", `${walletName} could not sign the reviewed payment. No transaction was submitted.`);
  }
}
