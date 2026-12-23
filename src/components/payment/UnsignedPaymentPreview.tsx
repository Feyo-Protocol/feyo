"use client";

import { StatusLink } from "../reliability/StatusLink";
import { isFromBeforeReset, readObservedTestnetEpoch, TESTNET_RESET_STORAGE_KEY } from "@/lib/stellar/testnet-reset";
import Link from "next/link";
import { observationLabel } from "@/lib/stellar/read-provider";
import { useEffect, useRef, useState } from "react";
import type { PaymentIntent } from "@/lib/payments/intent";
import type { PaymentAsset } from "@/lib/payments/intent";
import { archiveAndClearResolvedPaymentAttempt } from "@/lib/payments/history";
import { PaymentHistoryPanel } from "./PaymentHistoryPanel";
import { isVerifiedTestnetPaymentEvidence } from "@/lib/stellar/payment-verification";
import { parseStellarDestination } from "@/lib/stellar/address";
import { formatRemainingPreviewTime, remainingPreviewSeconds } from "@/lib/stellar/preview-time";
import { AssetDomainCheck } from "./AssetDomainCheck";
import { VerifiedPaymentReceipt } from "./VerifiedPaymentReceipt";
import {
  paymentAttemptStorageKey,
  persistSignedTestnetPaymentAttempt,
  readTestnetPaymentAttempt,
  reconcileTestnetPaymentAttempt,
  submitPersistedTestnetPaymentAttempt,
  type AttemptLookup,
  type StoredTestnetPaymentAttempt,
  type AttemptOutcome,
} from "@/lib/stellar/payment-attempt";
import {
  buildUnsignedTestnetPaymentPreview,
  confirmUnsignedPaymentReview,
  isUnsignedPaymentPreviewExpired,
  type ReviewedUnsignedTestnetPayment,
  type UnsignedPaymentPreviewError,
  type UnsignedTestnetPaymentPreview,
  samePaymentAsset,
} from "@/lib/stellar/payment-preview";
import { trackTestnetPaymentAttempt, type TrackerProgress } from "@/lib/stellar/payment-tracker";
import type { WalletAdapter } from "@/wallet/types";

interface UnsignedPaymentPreviewProps {
  onProgress?: (value: { signed: boolean; submitted: boolean; verified: boolean }) => void;
  walletAdapter: WalletAdapter;
  /** Connected public source address; undefined when no wallet is connected. */
  source: string | undefined;
  /** Validated local draft intent; undefined until a draft exists. */
  intent: PaymentIntent | undefined;
  /** Explicit operation choice. A missing value is a classic payment. */
  operationType?: "payment" | "create_account";
}

type ViewState =
  | { status: "idle" }
  | { status: "building" }
  | { status: "error"; error: UnsignedPaymentPreviewError }
  | { status: "ready"; preview: UnsignedTestnetPaymentPreview; reviewError?: string }
  | { status: "reviewed"; preview: UnsignedTestnetPaymentPreview; review: ReviewedUnsignedTestnetPayment; signError?: string }
  | { status: "signing"; preview: UnsignedTestnetPaymentPreview; review: ReviewedUnsignedTestnetPayment }
  | { status: "signed"; preview: UnsignedTestnetPaymentPreview }
  | { status: "expired" };

function stroopsToXlm(stroops: string): string {
  const value = stroops.padStart(8, "0");
  const whole = value.slice(0, -7).replace(/^0+(?=\d)/, "");
  const fraction = value.slice(-7).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

function formatUnix(seconds: string): string {
  return new Date(Number(seconds) * 1000).toISOString().replace(".000Z", "Z");
}

function assetLabel(asset: PaymentAsset): string {
  return asset.type === "native" ? "XLM" : `${asset.code} issued by ${asset.issuer}`;
}

function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/**
 * Builds and displays an unsigned native-XLM or issued-asset Testnet payment for review.
 * Parents remount this component (via `key`) whenever the draft, wallet
 * account or network changes so a stale preview is never shown.
 */
export function UnsignedPaymentPreview({ walletAdapter, source, intent, operationType = "payment", onProgress }: UnsignedPaymentPreviewProps) {
  const [state, setState] = useState<ViewState>({ status: "idle" });
  const [acknowledged, setAcknowledged] = useState(false);
  const [createAccountAcknowledged, setCreateAccountAcknowledged] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<AttemptLookup>({ status: "empty" });
  const [attemptOutcomeState, setAttemptOutcome] = useState<AttemptOutcome | null>(null);
  const [attemptBusy, setAttemptBusy] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [trackerProgress, setTrackerProgress] = useState<TrackerProgress | null>(null);
  const [remainingTime, setRemainingTime] = useState("");
  const [timeAnnouncement, setTimeAnnouncement] = useState("");
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0);
  const [historyFeedback, setHistoryFeedback] = useState("");
  const [resetEpochVersion, setResetEpochVersion] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const signingControllerRef = useRef<AbortController | null>(null);
  const attemptControllerRef = useRef<AbortController | null>(null);
  const trackerControllerRef = useRef<AbortController | null>(null);
  const copyRequestRef = useRef(0);
  const previousRemainingRef = useRef<number | null>(null);

  const candidateOutcome = attempt.status === "stored" && attemptOutcomeState &&
    (attemptOutcomeState.status === "blocked" || attemptOutcomeState.transactionHash === attempt.attempt.transactionHash)
    ? attemptOutcomeState : null;
  const evidence = candidateOutcome?.status === "verified" ? candidateOutcome.verification.evidence : null;
  const verifiedAttemptEvidence = attempt.status === "stored" && evidence &&
    isVerifiedTestnetPaymentEvidence(evidence) &&
    evidence.transactionHash === attempt.attempt.transactionHash &&
    evidence.source === attempt.attempt.source &&
    evidence.destination === attempt.attempt.destination &&
    evidence.amountStroops === attempt.attempt.amountStroops &&
    evidence.operationType === (attempt.attempt.operationType ?? "payment") &&
    samePaymentAsset(evidence.asset, attempt.attempt.asset ?? { type: "native", code: "XLM" })
    ? evidence : null;
  const attemptOutcome = candidateOutcome?.status === "verified" && !verifiedAttemptEvidence
    ? null : candidateOutcome;

  const hasSigned = attempt.status === "stored";
  const hasSubmitted = attempt.status === "stored" && attempt.attempt.broadcastRequested;
  const hasVerified = !!verifiedAttemptEvidence;
  useEffect(() => { onProgress?.({ signed: hasSigned, submitted: hasSubmitted, verified: hasVerified }); }, [onProgress, hasSigned, hasSubmitted, hasVerified]);

  useEffect(() => () => {
    controllerRef.current?.abort();
    signingControllerRef.current?.abort();
    attemptControllerRef.current?.abort();
    trackerControllerRef.current?.abort();
    copyRequestRef.current += 1;
  }, []);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (!active) return;
      trackerControllerRef.current?.abort();
      setTracking(false);
      setTrackerProgress(null);
      if (!source) { setAttempt({ status: "empty" }); return; }
      const storage = browserStorage();
      setAttempt(storage
        ? readTestnetPaymentAttempt(storage, source)
        : { status: "invalid", message: "Browser storage is unavailable. No payment can be submitted." });
    };
    queueMicrotask(refresh);
    const onStorage = (event: StorageEvent) => {
      if (event.key === TESTNET_RESET_STORAGE_KEY) {
        setResetEpochVersion((v) => v + 1);
      }
      if (source && event.key === paymentAttemptStorageKey(source)) {
        setAttemptOutcome(null);
        refresh();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => { active = false; window.removeEventListener("storage", onStorage); };
  }, [source]);

  useEffect(() => {
    const pause = () => {
      if (document.visibilityState === "hidden") {
        trackerControllerRef.current?.abort();
        setTracking(false);
      }
    };
    document.addEventListener("visibilitychange", pause);
    return () => document.removeEventListener("visibilitychange", pause);
  }, []);

  const preview = state.status === "ready" || state.status === "reviewed" ? state.preview : undefined;
  useEffect(() => () => { copyRequestRef.current += 1; }, [preview]);
  useEffect(() => {
    if (!preview) {
      previousRemainingRef.current = null;
      return;
    }
    const update = () => {
      const remaining = remainingPreviewSeconds(preview.maxTime, Date.now());
      setRemainingTime(formatRemainingPreviewTime(remaining));
      if (remaining === 0) {
        setTimeAnnouncement("Preview expired. Build a fresh preview.");
        setState({ status: "expired" });
        return;
      }
      if (previousRemainingRef.current !== null && previousRemainingRef.current > 60 && remaining <= 60) {
        setTimeAnnouncement("One minute remains before this preview expires.");
      }
      previousRemainingRef.current = remaining;
    };
    previousRemainingRef.current = null;
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [preview]);

  const unavailableReason = !source
    ? "Connect a Stellar Testnet wallet to use it as the payment source."
    : !intent
      ? "Create a local draft first."
      : null;

  async function build() {
    if (!source || !intent) return;
    controllerRef.current?.abort();
    signingControllerRef.current?.abort();
    trackerControllerRef.current?.abort();
    setTracking(false);
    setTrackerProgress(null);
    const controller = new AbortController();
    controllerRef.current = controller;
    setAcknowledged(false);
    setCreateAccountAcknowledged(false);
    setCopyFeedback(null);
    setTimeAnnouncement("");
    setState({ status: "building" });
    const result = await buildUnsignedTestnetPaymentPreview(source, intent, { signal: controller.signal, operationType });
    if (controller.signal.aborted) return;
    setState(result.ok ? { status: "ready", preview: result.preview } : { status: "error", error: result.error });
  }

  function confirmReview() {
    if (state.status !== "ready") return;
    if (state.preview.operationType === "create_account" && !createAccountAcknowledged) return;
    if (isUnsignedPaymentPreviewExpired(state.preview)) {
      setState({ status: "expired" });
      return;
    }
    const result = confirmUnsignedPaymentReview(state.preview, { acknowledged });
    if (result.ok) setState({ status: "reviewed", preview: state.preview, review: result.review });
    else if (result.code === "expired") setState({ status: "expired" });
    else setState({ ...state, reviewError: result.message });
  }

  async function sign() {
    if (state.status !== "reviewed" || attempt.status !== "empty") return;
    signingControllerRef.current?.abort();
    const controller = new AbortController();
    signingControllerRef.current = controller;
    const { preview, review } = state;
    setState({ status: "signing", preview, review });
    const result = await walletAdapter.signReviewedPayment(review, { approved: true, signal: controller.signal });
    if (controller.signal.aborted) return;
    if (!result.ok) {
      setState({ status: "reviewed", preview, review, signError: result.message });
      return;
    }
    const storage = browserStorage();
    const saved = storage
      ? await persistSignedTestnetPaymentAttempt(review, result.signedXdr, { storage })
      : { ok: false as const, message: "Browser storage is unavailable. Nothing was submitted." };
    if (controller.signal.aborted) return;
    if (!saved.ok) {
      setState({ status: "reviewed", preview, review, signError: `${saved.message} The signed envelope was discarded.` });
      return;
    }
    setAttempt({ status: "stored", attempt: saved.attempt });
    setAttemptOutcome(null);
    setState({ status: "signed", preview });
  }

  async function checkAttempt(submit: boolean) {
    if (attempt.status !== "stored" || attemptBusy) return;
    trackerControllerRef.current?.abort();
    setTracking(false);
    setTrackerProgress(null);
    const storage = browserStorage();
    if (!storage) {
      setAttemptOutcome({ status: "blocked", message: "Browser storage became unavailable. Nothing was submitted." });
      return;
    }
    const current = attempt.attempt;
    attemptControllerRef.current?.abort();
    const controller = new AbortController();
    attemptControllerRef.current = controller;
    setAttemptBusy(true);
    const result = submit
      ? await submitPersistedTestnetPaymentAttempt(current, {
          storage,
          confirmWallet: () => walletAdapter.confirmActiveTestnetAccount(current.source),
          signal: controller.signal,
        })
      : await reconcileTestnetPaymentAttempt(current, { signal: controller.signal });
    if (controller.signal.aborted) return;
    const latest = readTestnetPaymentAttempt(storage, current.source);
    setAttemptOutcome(latest.status === "stored" && latest.attempt.attemptId === current.attemptId ? result : null);
    setAttempt(latest);
    setAttemptBusy(false);
    if (submit && latest.status === "stored" && latest.attempt.attemptId === current.attemptId && result.status === "pending") {
      void runTracking(latest.attempt, result.rejectionReason);
    }
  }

  /** Read-only exact-hash follow-up; starting again resumes after a stop. */
  async function runTracking(current: StoredTestnetPaymentAttempt, rejectionReason?: string) {
    if (document.visibilityState === "hidden") return;
    trackerControllerRef.current?.abort();
    const controller = new AbortController();
    trackerControllerRef.current = controller;
    setTracking(true);
    setTrackerProgress(null);
    const result = await trackTestnetPaymentAttempt(current, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (controller.signal.aborted) return;
        const outcome = progress.outcome.status === "pending" && rejectionReason
          ? { ...progress.outcome, rejectionReason } : progress.outcome;
        setTrackerProgress({ ...progress, outcome });
        setAttemptOutcome(outcome);
      },
    });
    if (controller.signal.aborted) return;
    const storage = browserStorage();
    const latest = storage ? readTestnetPaymentAttempt(storage, current.source) : { status: "invalid" as const, message: "Browser storage became unavailable." };
    if (latest.status === "stored" && latest.attempt.attemptId === current.attemptId && result.status !== "invalid" && result.outcome) {
      setAttemptOutcome(result.outcome.status === "pending" && rejectionReason ? { ...result.outcome, rejectionReason } : result.outcome);
    }
    setAttempt(latest);
    setTracking(false);
  }

  function startTracking() {
    if (attempt.status !== "stored" || tracking || attemptBusy) return;
    void runTracking(attempt.attempt, attemptOutcome?.status === "pending" ? attemptOutcome.rejectionReason : undefined);
  }

  function stopTracking() {
    trackerControllerRef.current?.abort();
    setTracking(false);
  }

  async function clearResolvedAttempt() {
    if (attempt.status !== "stored" || (attemptOutcome?.status !== "verified" && attemptOutcome?.status !== "failed" && attemptOutcome?.status !== "expired")) return;
    const storage = browserStorage();
    if (!storage) return;
    const result = await archiveAndClearResolvedPaymentAttempt(storage, attempt.attempt.source, attempt.attempt.attemptId, attemptOutcome);
    if (!result.ok) {
      setHistoryFeedback(result.message);
      return;
    }
    setAttempt({ status: "empty" });
    setState({ status: "idle" });
    setAttemptOutcome(null);
    setHistoryFeedback("Resolved payment facts were saved to this browser's local history before the signed envelope was removed.");
    setHistoryRefreshToken((value) => value + 1);
  }

  async function copyUnsignedXdr(xdr: string) {
    const request = ++copyRequestRef.current;
    setCopyFeedback(null);
    try {
      if (typeof navigator.clipboard?.writeText !== "function") {
        if (request === copyRequestRef.current) setCopyFeedback("Clipboard is unavailable. Select and copy the unsigned XDR above instead.");
        return;
      }
      await navigator.clipboard.writeText(xdr);
      if (request === copyRequestRef.current) setCopyFeedback("Unsigned XDR copied to clipboard.");
    } catch {
      if (request === copyRequestRef.current) setCopyFeedback("Could not copy the unsigned XDR. Allow clipboard access or select and copy it above.");
    }
  }

  return (
    <section className="recipient-readiness unsigned-preview" aria-labelledby="unsigned-preview-title">
      <div className="recipient-readiness__heading">
        <div>
          <p className="recipient-readiness__eyebrow">UNSIGNED PREVIEW · TESTNET</p>
          <h3 id="unsigned-preview-title">Review the transaction</h3>
        </div>
        <span className="unsigned-preview__badge" data-testid="unsigned-preview-badge">{attemptOutcome?.status === "verified" ? "Verified · Testnet" : attemptOutcome?.status === "failed" ? "Failed · Testnet" : attemptOutcome?.status === "expired" ? "Expired · Not settled" : attemptOutcome?.status === "mismatched" ? "Ledger mismatch" : attempt.status === "stored" ? attempt.attempt.broadcastRequested ? "Broadcast requested · Unverified" : "Signed · Not submitted" : state.status === "signed" ? "Signed · Not submitted" : "Not signed · Not submitted"}</span>
      </div>

      {unavailableReason ? (
        <p className="recipient-readiness__message" role="status">{unavailableReason}</p>
      ) : state.status === "idle" ? (
        <p className="recipient-readiness__message">
          Reads your source account sequence, the destination account and current fees from Testnet Horizon or the supported Stellar RPC fallback, then builds an unsigned transaction for you to inspect. Nothing is signed or sent.
        </p>
      ) : state.status === "building" ? (
        <p className="recipient-readiness__message" role="status" aria-live="polite">Reading Testnet account and fee context…</p>
      ) : state.status === "error" ? (
        <div className="recipient-readiness__result" data-tone={state.error.code === "horizon_unavailable" ? "error" : "warning"} role="alert">
          <strong>Preview not built</strong>
          <p>{state.error.message}</p>
          {state.error.code === "horizon_unavailable" && <StatusLink />}
          {state.error.observations && <dl>{(["source", "recipient", "fee", "baseReserve"] as const).map(kind => state.error.observations?.[kind] ? <div key={kind}><dt>{kind === "source" ? "Source account read" : kind === "recipient" ? "Recipient account read" : kind === "fee" ? "Fee estimate read" : "Base reserve read"}</dt><dd>{observationLabel(state.error.observations![kind]!)}</dd></div> : null)}</dl>}
        </div>
      ) : state.status === "expired" ? (
        <div className="recipient-readiness__result" data-tone="warning" role="alert">
          <strong>Preview expired</strong>
          <p>The transaction time window has passed and the account data may be stale. Build a fresh preview.</p>
        </div>
      ) : (
        <div className="recipient-readiness__result" data-tone={state.status === "reviewed" ? "positive" : "warning"} role="status">
          <strong>
            {state.status === "signed"
              ? "Signed · Not submitted"
              : state.status === "reviewed" || state.status === "signing"
              ? "Reviewed · Not signed · Not submitted"
              : state.preview.operationType === "create_account"
              ? `Creates a new account with ${state.preview.amount} XLM`
              : `Unsigned payment of ${state.preview.amount} ${state.preview.asset.code}`}
          </strong>
          <p>These fields were decoded from the unsigned transaction data, not copied from the form. Ledger status is shown separately below.</p>
          <dl className="recipient-readiness__details">
            <div><dt>Network</dt><dd>Stellar Testnet</dd></div>
            <div><dt>Operation</dt><dd>{state.preview.operationType === "create_account" ? "Creates a new account · not a payment" : "Classic payment"}</dd></div>
            <div><dt>Amount</dt><dd>{state.preview.amount} {state.preview.asset.code} <small>({state.preview.amountStroops} {state.preview.asset.type === "native" ? "stroops" : "asset units at 7 decimal places"})</small></dd></div>
            {state.preview.operationType === "create_account" && <>
              <div><dt>Minimum starting balance</dt><dd>{state.preview.minimumBalanceStroops} stroops · two base reserves</dd></div>
              {state.preview.baseReserveStroops !== undefined && <div><dt>Base reserve read</dt><dd>{state.preview.baseReserveStroops} stroops from the latest Testnet ledger</dd></div>}
            </>}
            {state.preview.asset.type === "issued" && <div><dt>Asset issuer</dt><dd><code>{state.preview.asset.issuer}</code><AssetDomainCheck key={`${state.preview.asset.code}:${state.preview.asset.issuer}`} code={state.preview.asset.code} issuer={state.preview.asset.issuer} /></dd></div>}
            <div><dt>Source</dt><dd><code>{state.preview.source}</code></dd></div>
            <div><dt>Destination</dt><dd><code>{state.preview.destination}</code>{parseStellarDestination(state.preview.destination)?.muxedId !== undefined && <small>Muxed destination · base account <code>{parseStellarDestination(state.preview.destination)?.baseAddress}</code> · recipient ID <code>{parseStellarDestination(state.preview.destination)?.muxedId}</code></small>}</dd></div>
            <div><dt>Maximum network fee bid</dt><dd>{stroopsToXlm(state.preview.feeStroops)} XLM <small>({state.preview.feeStroops} stroops)</small></dd></div>
            <div><dt>Source XLM total</dt><dd>{state.preview.sourceNativeBalance} XLM</dd></div>
            <div><dt>Minimum XLM reserve</dt><dd>{state.preview.minimumNativeReserve} XLM</dd></div>
            <div><dt>XLM committed to offers</dt><dd>{state.preview.nativeSellingLiabilities} XLM</dd></div>
            <div><dt>Spendable XLM observed</dt><dd>{state.preview.spendableNativeBalance} XLM</dd></div>
            <div><dt>Sequence</dt><dd>{state.preview.sequence}</dd></div>
            {state.preview.observations && <>{(["source", "recipient", "fee", "baseReserve"] as const).map(kind => state.preview.observations?.[kind] ? <div key={kind}><dt>{kind === "source" ? "Source account read" : kind === "recipient" ? "Recipient account read" : kind === "fee" ? "Fee estimate read" : "Base reserve read"}</dt><dd>{observationLabel(state.preview.observations![kind]!)}</dd></div> : null)}</>}
            <div><dt>Valid from</dt><dd>{formatUnix(state.preview.minTime)}</dd></div>
            <div><dt>Expires</dt><dd>{formatUnix(state.preview.maxTime)}</dd></div>
            <div><dt>Expires in</dt><dd data-testid="preview-countdown" aria-live="off">{remainingTime}</dd></div>
            <div><dt>Memo</dt><dd>{state.preview.memo === "none" ? "None" : state.preview.memo.type === "text" ? `Text: ${state.preview.memo.value}` : `ID: ${state.preview.memo.value}`}</dd></div>
            <div><dt>Unsigned preview signatures</dt><dd>0</dd></div>
          </dl>
          <p className="recipient-readiness__caveat">This is the most the transaction offers for network inclusion. The fee actually charged may be lower and is known only from ledger evidence.</p>
          <span className="sr-only" role="status" aria-live="polite" data-testid="preview-time-announcement">{timeAnnouncement}</span>
          <details className="unsigned-preview__xdr">
            <summary>Unsigned transaction XDR</summary>
            <code data-testid="unsigned-preview-xdr">{state.preview.unsignedXdr}</code>
            <button className="recipient-readiness__retry" type="button" onClick={() => void copyUnsignedXdr(state.preview.unsignedXdr)}>
              Copy XDR
            </button>
            <p className="unsigned-preview__copy-feedback" role="status" aria-live="polite" aria-atomic="true" data-testid="copy-xdr-feedback">
              {copyFeedback ?? ""}
            </p>
          </details>
          {state.status === "ready" ? (
            <div className="unsigned-preview__review">
              <label>
                <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
                {state.preview.operationType === "create_account"
                  ? "I reviewed the new account this creates, the exact starting balance, fee and expiry."
                  : state.preview.asset.type === "native"
                  ? "I reviewed the destination, exact amount, memo, fee and expiry."
                  : "I reviewed the destination, exact asset and issuer, amount, memo, fee and expiry."}
              </label>
              {state.preview.operationType === "create_account" && <>
                <label data-testid="create-account-confirmation">
                  <input type="checkbox" checked={createAccountAcknowledged} onChange={(event) => setCreateAccountAcknowledged(event.target.checked)} />
                  I understand this creates a brand-new account. A mistyped but valid address would receive XLM nobody can recover.
                </label>
                <p className="recipient-readiness__caveat">This is not a payment to an existing account. Verify the full destination with the recipient before continuing.</p>
              </>}
              {state.reviewError && <p className="field-error" role="alert">{state.reviewError}</p>}
              <button className="recipient-readiness__retry" type="button" disabled={!acknowledged || (state.preview.operationType === "create_account" && !createAccountAcknowledged)} onClick={confirmReview}>
                Confirm review
              </button>
            </div>
          ) : state.status === "signed" ? (
            <p className="recipient-readiness__caveat" role="status">{walletAdapter.name} signed this Testnet envelope after your approval. The signed attempt was saved locally for deliberate submission and exact-hash recovery.</p>
          ) : (
            <div className="unsigned-preview__review">
              <p className="recipient-readiness__caveat">Review recorded at {state.review.reviewedAt}. {walletAdapter.name} will ask you to approve this exact Testnet payment. Signing does not submit it or move funds.</p>
              {state.status === "reviewed" && state.signError && <p className="field-error" role="alert">{state.signError}</p>}
              <button className="recipient-readiness__retry" type="button" disabled={state.status === "signing" || attempt.status !== "empty"} onClick={() => void sign()}>
                {state.status === "signing" ? `Waiting for ${walletAdapter.name}…` : `Sign in ${walletAdapter.name}`}
              </button>
            </div>
          )}
        </div>
      )}

      {attempt.status === "invalid" ? (
        <div className="recipient-readiness__result" data-tone="error" role="alert"><strong>Stored attempt needs investigation</strong><p>{attempt.message}</p></div>
      ) : attempt.status === "stored" ? (
        (() => {
          void resetEpochVersion;
          const resetEpoch = readObservedTestnetEpoch(browserStorage());
          const preResetAttempt = isFromBeforeReset({ createdAt: attempt.attempt.createdAt }, resetEpoch);
          return <>
          <div className="recipient-readiness__result" data-tone={attemptOutcome?.status === "verified" ? "positive" : "warning"} role="status" aria-live="polite" data-pre-reset={preResetAttempt ? "true" : undefined}>
            <strong>{preResetAttempt ? "From before the reset" : attemptOutcome?.status === "verified" ? attempt.attempt.operationType === "create_account" ? "Account creation verified on Testnet" : "Payment verified on Testnet" : attemptOutcome?.status === "failed" ? "Transaction failed on Testnet" : attemptOutcome?.status === "expired" ? "Signed attempt expired without settlement" : attempt.attempt.broadcastRequested ? "Submission requested · result uncertain" : "Signed · not submitted"}</strong>
            {preResetAttempt && (
              <p role="alert" data-testid="attempt-pre-reset-notice">
                This saved attempt is from before the reset and cannot be submitted on the new Testnet. Check its exact hash to confirm it never settled, then clear it to continue. Feyo kept your other saved data; review it on <Link href="/app/privacy">Privacy &amp; saved data</Link>.
              </p>
            )}
            <p>{attempt.attempt.operationType === "create_account" ? "Saved account creation:" : "Saved payment:"} {stroopsToXlm(attempt.attempt.amountStroops)} {assetLabel(attempt.attempt.asset ?? { type: "native", code: "XLM" })} to <code>{attempt.attempt.destination}</code>.</p>
            {attempt.attempt.memo && <p>Memo: {attempt.attempt.memo.type === "text" ? `Text: ${attempt.attempt.memo.value}` : `ID: ${attempt.attempt.memo.value}`}</p>}
            <p>Maximum network fee bid: {stroopsToXlm(attempt.attempt.feeStroops)} XLM. The fee actually charged may be lower. Expires: {formatUnix(attempt.attempt.maxTime)}.</p>
            <p>Transaction hash: <code>{attempt.attempt.transactionHash}</code></p>
            <p>{attemptOutcome?.status === "verified" ? `Verified in ledger ${attemptOutcome.verification.evidence.ledger}.` : attemptOutcome?.status === "failed" || attemptOutcome?.status === "mismatched" ? attemptOutcome.verification.message : attemptOutcome?.status === "pending" || attemptOutcome?.status === "blocked" || attemptOutcome?.status === "expired" ? attemptOutcome.message : "A signature alone is not a payment. Submit only after checking this destination and amount again."}</p>
            {attemptOutcome?.status === "pending" && attemptOutcome.rejectionReason && (
              <p data-testid="submission-rejection-reason"><strong>Horizon reason:</strong> {attemptOutcome.rejectionReason} This is diagnostic only; the exact-hash ledger lookup decides whether the payment settled.</p>
            )}
            {attempt.attempt.broadcastRequested && attemptOutcome?.status !== "verified" && attemptOutcome?.status !== "failed" && attemptOutcome?.status !== "mismatched" && attemptOutcome?.status !== "expired" && (
              <div className="unsigned-preview__tracker" data-testid="submission-tracker" aria-live="off">
                <p>
                  {tracking && trackerProgress
                    ? `Read-only ledger check ${trackerProgress.checks} of ${trackerProgress.maxChecks}.`
                    : tracking
                      ? "Starting read-only ledger checks…"
                      : trackerProgress
                        ? `Stopped after ${trackerProgress.checks} read-only ledger check${trackerProgress.checks === 1 ? "" : "s"}.`
                        : "Follow this exact hash until the ledger answers. Tracking never sends or resends a transaction."}
                </p>
                {tracking && trackerProgress?.rateLimited && <p>Horizon is rate limiting reads; waiting longer before the next check.</p>}
                <div className="unsigned-preview__review">
                  {tracking
                    ? <button className="recipient-readiness__retry" type="button" onClick={stopTracking}>Stop tracking</button>
                    : <button className="recipient-readiness__retry" type="button" disabled={attemptBusy} onClick={() => void startTracking()}>{trackerProgress ? "Resume tracking" : "Track exact hash"}</button>}
                </div>
              </div>
            )}
            <div className="unsigned-preview__review">
              <button className="recipient-readiness__retry" type="button" disabled={attemptBusy} onClick={() => void checkAttempt(false)}>{attemptBusy ? "Checking…" : "Check exact hash"}</button>
              {!preResetAttempt && attemptOutcome?.status !== "verified" && attemptOutcome?.status !== "failed" && attemptOutcome?.status !== "mismatched" && attemptOutcome?.status !== "expired" && (
                <button className="recipient-readiness__retry" type="button" disabled={attemptBusy} onClick={() => void checkAttempt(true)}>{attempt.attempt.broadcastRequested ? "Retry same signed envelope" : "Submit signed payment"}</button>
              )}
              {(attemptOutcome?.status === "verified" || attemptOutcome?.status === "failed" || attemptOutcome?.status === "expired") && (
                <button className="recipient-readiness__retry" type="button" onClick={() => void clearResolvedAttempt()}>Save to history and clear signed attempt</button>
              )}
            </div>
            <p className="recipient-readiness__caveat">The signed XDR is kept in this browser until you clear a resolved attempt. Never use a shared browser for this step.</p>
          </div>
          {verifiedAttemptEvidence && <VerifiedPaymentReceipt key={`${verifiedAttemptEvidence.transactionHash}:${verifiedAttemptEvidence.verifiedAt}`} evidence={verifiedAttemptEvidence} />}
        </>;
        })()
      ) : null}

      {historyFeedback && <p role="status" aria-live="polite">{historyFeedback}</p>}
      <PaymentHistoryPanel account={source} refreshToken={historyRefreshToken} />

      {!unavailableReason && state.status !== "building" && (
        <button className="create-draft-button" type="button" onClick={() => void build()}>
          {state.status === "idle" ? "Build unsigned preview" : "Rebuild with fresh data"} <span>→</span>
        </button>
      )}

      <p className="recipient-readiness__footnote">
        Feyo requests a signature only after you confirm review and choose Sign in {walletAdapter.name}. Submission requires a separate click. It never requests a private key. Unsigned account and fee observations may use Stellar RPC. Signing, submission and independent settlement verification still require public Testnet Horizon.
      </p>
    </section>
  );
}
