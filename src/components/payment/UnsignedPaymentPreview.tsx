"use client";

import { useEffect, useRef, useState } from "react";
import type { PaymentIntent } from "@/lib/payments/intent";
import {
  buildUnsignedTestnetPaymentPreview,
  confirmUnsignedPaymentReview,
  isUnsignedPaymentPreviewExpired,
  type ReviewedUnsignedTestnetPayment,
  type UnsignedPaymentPreviewError,
  type UnsignedTestnetPaymentPreview,
} from "@/lib/stellar/payment-preview";
import type { FreighterAdapter } from "@/wallet/freighter-adapter";

interface UnsignedPaymentPreviewProps {
  walletAdapter: FreighterAdapter;
  /** Connected public source address; undefined when no wallet is connected. */
  source: string | undefined;
  /** Validated local draft intent; undefined until a draft exists. */
  intent: PaymentIntent | undefined;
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

/**
 * Builds and displays an unsigned native-XLM Testnet payment for review.
 * Parents remount this component (via `key`) whenever the draft, wallet
 * account or network changes so a stale preview is never shown.
 */
export function UnsignedPaymentPreview({ walletAdapter, source, intent }: UnsignedPaymentPreviewProps) {
  const [state, setState] = useState<ViewState>({ status: "idle" });
  const [acknowledged, setAcknowledged] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const signingControllerRef = useRef<AbortController | null>(null);
  const copyRequestRef = useRef(0);

  useEffect(() => () => {
    controllerRef.current?.abort();
    signingControllerRef.current?.abort();
    copyRequestRef.current += 1;
  }, []);

  const preview = state.status === "ready" || state.status === "reviewed" ? state.preview : undefined;
  useEffect(() => () => { copyRequestRef.current += 1; }, [preview]);
  useEffect(() => {
    if (!preview) return;
    const remainingMs = Number(preview.maxTime) * 1000 - Date.now();
    const timer = setTimeout(() => setState({ status: "expired" }), Math.max(0, remainingMs));
    return () => clearTimeout(timer);
  }, [preview]);

  const unavailableReason = !source
    ? "Connect a Stellar Testnet wallet to use it as the payment source."
    : !intent
      ? "Create a local draft first."
      : intent.asset.type !== "native"
        ? "Unsigned previews currently support native XLM only. Issued assets need a separate reviewed milestone."
        : null;

  async function build() {
    if (!source || !intent) return;
    controllerRef.current?.abort();
    signingControllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setAcknowledged(false);
    setCopyFeedback(null);
    setState({ status: "building" });
    const result = await buildUnsignedTestnetPaymentPreview(source, intent, { signal: controller.signal });
    if (controller.signal.aborted) return;
    setState(result.ok ? { status: "ready", preview: result.preview } : { status: "error", error: result.error });
  }

  function confirmReview() {
    if (state.status !== "ready") return;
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
    if (state.status !== "reviewed") return;
    signingControllerRef.current?.abort();
    const controller = new AbortController();
    signingControllerRef.current = controller;
    const { preview, review } = state;
    setState({ status: "signing", preview, review });
    const result = await walletAdapter.signReviewedPayment(review, { approved: true, signal: controller.signal });
    if (controller.signal.aborted) return;
    // The signed envelope is intentionally discarded here. This milestone has no submission path.
    setState(result.ok
      ? { status: "signed", preview }
      : { status: "reviewed", preview, review, signError: result.message });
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
          <p className="recipient-readiness__eyebrow">UNSIGNED PREVIEW · TESTNET · XLM ONLY</p>
          <h3 id="unsigned-preview-title">Review the transaction</h3>
        </div>
        <span className="unsigned-preview__badge" data-testid="unsigned-preview-badge">{state.status === "signed" ? "Signed · Not submitted" : "Not signed · Not submitted"}</span>
      </div>

      {unavailableReason ? (
        <p className="recipient-readiness__message" role="status">{unavailableReason}</p>
      ) : state.status === "idle" ? (
        <p className="recipient-readiness__message">
          Reads your source account sequence, the destination account and current fees from Testnet Horizon, then builds an unsigned transaction for you to inspect. Nothing is signed or sent.
        </p>
      ) : state.status === "building" ? (
        <p className="recipient-readiness__message" role="status" aria-live="polite">Reading Testnet account and fee context…</p>
      ) : state.status === "error" ? (
        <div className="recipient-readiness__result" data-tone={state.error.code === "horizon_unavailable" ? "error" : "warning"} role="alert">
          <strong>Preview not built</strong>
          <p>{state.error.message}</p>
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
              : `Unsigned payment of ${state.preview.amount} XLM`}
          </strong>
          <p>These fields were decoded from the unsigned transaction data, not copied from the form. No funds have moved.</p>
          <dl className="recipient-readiness__details">
            <div><dt>Network</dt><dd>Stellar Testnet</dd></div>
            <div><dt>Amount</dt><dd>{state.preview.amount} XLM <small>({state.preview.amountStroops} stroops)</small></dd></div>
            <div><dt>Source</dt><dd><code>{state.preview.source}</code></dd></div>
            <div><dt>Destination</dt><dd><code>{state.preview.destination}</code></dd></div>
            <div><dt>Network fee</dt><dd>{stroopsToXlm(state.preview.feeStroops)} XLM <small>({state.preview.feeStroops} stroops)</small></dd></div>
            <div><dt>Sequence</dt><dd>{state.preview.sequence}</dd></div>
            <div><dt>Valid from</dt><dd>{formatUnix(state.preview.minTime)}</dd></div>
            <div><dt>Expires</dt><dd>{formatUnix(state.preview.maxTime)}</dd></div>
            <div><dt>Memo</dt><dd>None</dd></div>
            <div><dt>Unsigned preview signatures</dt><dd>0</dd></div>
          </dl>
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
                I reviewed the destination, exact amount, fee and expiry.
              </label>
              {state.reviewError && <p className="field-error" role="alert">{state.reviewError}</p>}
              <button className="recipient-readiness__retry" type="button" disabled={!acknowledged} onClick={confirmReview}>
                Confirm review
              </button>
            </div>
          ) : state.status === "signed" ? (
            <p className="recipient-readiness__caveat" role="status">Freighter signed this Testnet envelope after your approval. Feyo did not submit it; no payment has been verified. The signed envelope is not retained here.</p>
          ) : (
            <div className="unsigned-preview__review">
              <p className="recipient-readiness__caveat">Review recorded at {state.review.reviewedAt}. Freighter will ask you to approve this exact Testnet payment. Signing does not submit it or move funds.</p>
              {state.status === "reviewed" && state.signError && <p className="field-error" role="alert">{state.signError}</p>}
              <button className="recipient-readiness__retry" type="button" disabled={state.status === "signing"} onClick={() => void sign()}>
                {state.status === "signing" ? "Waiting for Freighter…" : "Sign in Freighter"}
              </button>
            </div>
          )}
        </div>
      )}

      {!unavailableReason && state.status !== "building" && (
        <button className="create-draft-button" type="button" onClick={() => void build()}>
          {state.status === "idle" ? "Build unsigned preview" : "Rebuild with fresh data"} <span>→</span>
        </button>
      )}

      <p className="recipient-readiness__footnote">
        Feyo requests a signature only after you confirm review and choose Sign in Freighter. It never requests a private key or submits transactions. Account and fee data are read from public Testnet Horizon.
      </p>
    </section>
  );
}
