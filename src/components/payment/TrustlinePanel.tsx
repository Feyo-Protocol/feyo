"use client";

import { useEffect, useRef, useState } from "react";
import type { WalletAdapter } from "@/wallet/types";
import { testnetAttemptStorageKeys, trustlineAttemptStorageKey } from "@/lib/stellar/attempt-keys";
import {
  buildUnsignedTrustlinePreview,
  clearResolvedTrustlineAttempt,
  confirmTrustlineReview,
  persistSignedTrustlineAttempt,
  readTrustlineAttempt,
  reconcileTrustlineAttempt,
  submitPersistedTrustlineAttempt,
  type ReviewedTrustline,
  type StoredTrustlineAttempt,
  type TrustlineAction,
  type TrustlineOutcome,
  type TrustlinePreview,
} from "@/lib/stellar/trustline";

interface TrustlinePanelProps {
  walletAdapter: WalletAdapter;
  source: string | undefined;
  onVerified?: () => void;
}

interface View {
  status: "idle" | "building" | "ready" | "reviewed" | "signing" | "signed" | "error";
  preview?: TrustlinePreview;
  review?: ReviewedTrustline;
  error?: string;
}

/** Separate trustline flow: its own review, dedicated signer and separate submit click. */
export function TrustlinePanel({ walletAdapter, source, onVerified }: TrustlinePanelProps) {
  const [action, setAction] = useState<TrustlineAction>("add");
  const [code, setCode] = useState("");
  const [issuer, setIssuer] = useState("");
  const [limit, setLimit] = useState("");
  const [view, setView] = useState<View>({ status: "idle" });
  const [acknowledged, setAcknowledged] = useState(false);
  const [attempt, setAttempt] = useState<StoredTrustlineAttempt | null>(null);
  const [outcome, setOutcome] = useState<TrustlineOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => { controllerRef.current?.abort(); }, []);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (!active || !source) { setAttempt(null); setOutcome(null); return; }
      try {
        const storage = window.localStorage;
        const other = testnetAttemptStorageKeys(source).some((key) => key !== trustlineAttemptStorageKey(source) && storage.getItem(key) !== null);
        setBlocked(other ? "A saved payment, claim, batch or path attempt for this account uses the same sequence. Resolve it before changing a trustline." : null);
        const found = readTrustlineAttempt(storage, source);
        setAttempt(found.status === "stored" ? found.attempt : null);
        if (found.status === "invalid") setBlocked(found.message);
        setOutcome(null);
      } catch {
        setBlocked("Browser storage is unavailable. No trustline change can be authorized.");
      }
    };
    queueMicrotask(refresh);
    const onStorage = () => refresh();
    window.addEventListener("storage", onStorage);
    return () => { active = false; window.removeEventListener("storage", onStorage); };
  }, [source]);

  async function build() {
    if (!source || blocked) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setAcknowledged(false);
    setView({ status: "building" });
    const result = await buildUnsignedTrustlinePreview(source, {
      action, code: code.trim(), issuer: issuer.trim(), limit: limit.trim() || undefined,
      intentId: `tl_${Date.now()}`, idempotencyKey: globalThis.crypto.randomUUID(),
    }, { signal: controller.signal });
    if (controller.signal.aborted) return;
    setView(result.ok ? { status: "ready", preview: result.preview } : { status: "error", error: result.error.message });
  }

  function confirm() {
    if (view.status !== "ready" || !acknowledged || !view.preview) return;
    const preview = view.preview;
    const result = confirmTrustlineReview(preview, { acknowledged });
    if (result.ok) setView({ status: "reviewed", preview, review: result.review });
    else setView({ ...view, error: result.message });
  }

  async function sign() {
    if (view.status !== "reviewed" || !view.review || attempt) return;
    const review = view.review;
    try {
      if (!source || testnetAttemptStorageKeys(source).some((key) => window.localStorage.getItem(key) !== null)) {
        setView({ ...view, error: "A signed attempt is already saved for this account. Resolve it first." });
        return;
      }
    } catch { setView({ ...view, error: "Browser storage is unavailable." }); return; }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    if (!walletAdapter.signReviewedTrustline) {
      setView({ ...view, error: `${walletAdapter.name} cannot sign a separate trustline transaction.` });
      return;
    }
    setBusy(true);
    const result = await walletAdapter.signReviewedTrustline(review, { approved: true, signal: controller.signal });
    if (controller.signal.aborted) return;
    if (!result.ok) { setView({ ...view, error: result.message }); setBusy(false); return; }
    try {
      const storage = window.localStorage;
      const saved = await persistSignedTrustlineAttempt(review, result.signedXdr, { storage, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!saved.ok) { setView({ ...view, error: saved.message }); }
      else {
        setAttempt(saved.attempt);
        setView({ status: "signed", preview: view.preview });
      }
    } catch {
      setView({ ...view, error: "Browser storage is unavailable. The signed envelope was discarded." });
    }
    setBusy(false);
  }

  async function check(submit: boolean) {
    if (!attempt || busy) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    try {
      const storage = window.localStorage;
      const result = submit
        ? await submitPersistedTrustlineAttempt(attempt, { storage, signal: controller.signal, confirmWallet: () => walletAdapter.confirmActiveTestnetAccount(attempt.source) })
        : await reconcileTrustlineAttempt(attempt, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const latest = readTrustlineAttempt(storage, attempt.source);
      setAttempt(latest.status === "stored" ? latest.attempt : null);
      setOutcome(result);
      if (result.status === "verified") onVerified?.();
    } catch {
      if (controller.signal.aborted) return;
      setOutcome({ status: "pending", transactionHash: attempt.transactionHash, message: "The exact hash could not be checked. Keep this attempt." });
    }
    setBusy(false);
  }

  async function clear() {
    if (!attempt || !outcome || busy) return;
    setBusy(true);
    try {
      if (await clearResolvedTrustlineAttempt(attempt, outcome, { storage: window.localStorage })) {
        setAttempt(null); setOutcome(null); setView({ status: "idle" }); setAcknowledged(false);
      }
    } finally { setBusy(false); }
  }

  const preview = view.preview;
  return (
    <section className="trustline-panel" aria-labelledby="trustline-panel-title" data-testid="trustline-panel">
      <div className="recipient-readiness__heading">
        <div>
          <p className="recipient-readiness__eyebrow">CHANGE TRUST · TESTNET</p>
          <h3 id="trustline-panel-title">Add or remove a trustline</h3>
        </div>
        <span className="draft-tag">SEPARATE SIGNING</span>
      </div>
      <p className="recipient-readiness__message">This is not a payment. It uses a dedicated review and wallet signature, a separate submit click and a fresh account read after submission. No asset is called safe or official.</p>
      {!source ? <p className="recipient-readiness__message" role="status">Connect a Stellar Testnet wallet first.</p> : (
        <>
          {blocked && <div className="recipient-readiness__result" data-tone="warning" role="alert"><strong>Signed attempt present</strong><p>{blocked}</p></div>}
          {!attempt && view.status !== "reviewed" && view.status !== "signed" && (
            <form className="draft-form" onSubmit={(event) => { event.preventDefault(); void build(); }}>
              <label htmlFor="trustline-action">Action</label>
              <select id="trustline-action" value={action} onChange={(event) => setAction(event.target.value as TrustlineAction)}>
                <option value="add">Add a trustline</option>
                <option value="remove">Remove an empty trustline</option>
              </select>
              <label htmlFor="trustline-code">Asset code</label>
              <input id="trustline-code" value={code} maxLength={12} placeholder="USDC" onChange={(event) => setCode(event.target.value)} />
              <label htmlFor="trustline-issuer">Full issuer account</label>
              <input id="trustline-issuer" value={issuer} spellCheck={false} placeholder="G…" onChange={(event) => setIssuer(event.target.value)} />
              <label htmlFor="trustline-limit">Limit (optional when adding)</label>
              <input id="trustline-limit" value={limit} inputMode="decimal" placeholder="1000" onChange={(event) => setLimit(event.target.value)} />
              <button className="create-draft-button" type="submit" disabled={view.status === "building" || !!blocked}>{view.status === "building" ? "Reading Testnet…" : "Build unsigned trustline"}</button>
            </form>
          )}
          {view.status === "error" && <div className="recipient-readiness__result" data-tone="warning" role="alert"><strong>Trustline not built</strong><p>{view.error}</p></div>}
          {preview && (
            <div className="recipient-readiness__result" data-tone="warning" role="status">
              <strong>{preview.action === "add" ? "Add trustline · not signed" : "Remove trustline · not signed"}</strong>
              <dl className="recipient-readiness__details">
                <div><dt>Network</dt><dd>Stellar Testnet</dd></div>
                <div><dt>Operation</dt><dd>{preview.action === "add" ? "Adds a trustline" : "Removes an empty trustline"}</dd></div>
                <div><dt>Asset code</dt><dd><code>{preview.code}</code></dd></div>
                <div><dt>Issuer</dt><dd><code>{preview.issuer}</code></dd></div>
                <div><dt>Decoded limit</dt><dd>{preview.limitStroops} stroops</dd></div>
                <div><dt>Maximum network fee bid</dt><dd>{preview.feeStroops} stroops</dd></div>
                <div><dt>Expires</dt><dd>{new Date(Number(preview.maxTime) * 1000).toISOString()}</dd></div>
                {preview.minimumBalanceStroops !== undefined && <div><dt>Minimum XLM after reserve and fee</dt><dd>{preview.minimumBalanceStroops} stroops</dd></div>}
              </dl>
              <p className="recipient-readiness__caveat">These fields were decoded from the unsigned XDR. Verify the full issuer independently; Feyo makes no claim about this asset.</p>
              {view.status === "ready" && (
                <div className="unsigned-preview__review">
                  <label><input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />I reviewed the exact code, full issuer, limit, fee and expiry.</label>
                  <button type="button" className="recipient-readiness__retry" disabled={!acknowledged} onClick={confirm}>Confirm review</button>
                </div>
              )}
              {view.status === "reviewed" && (
                <div className="unsigned-preview__review">
                  <p>Reviewed. {walletAdapter.name} will ask you to approve this exact changeTrust transaction; signing does not submit it.</p>
                  {view.error && <p className="field-error" role="alert">{view.error}</p>}
                  <button type="button" className="recipient-readiness__retry" disabled={busy || !!attempt} onClick={() => void sign()}>Sign in {walletAdapter.name}</button>
                </div>
              )}
              {view.status === "signed" && <p className="recipient-readiness__caveat" role="status">Signed and saved locally. Submit with the separate button below.</p>}
            </div>
          )}
          {attempt && (
            <div className="recipient-readiness__result" data-tone={outcome?.status === "verified" ? "positive" : "warning"} role="status" aria-live="polite" data-testid="trustline-attempt">
              <strong>{outcome?.status === "verified" ? "Trustline change verified on Testnet" : outcome?.status === "failed" ? "Transaction failed on Testnet" : outcome?.status === "mismatched" ? "Ledger evidence did not match" : "Signed · result uncertain"}</strong>
              <p>{attempt.action === "add" ? "Adds" : "Removes"} <code>{attempt.code}</code> from issuer <code>{attempt.issuer}</code>.</p>
              <p>Transaction hash: <code>{attempt.transactionHash}</code></p>
              {outcome && <p>{outcome.status === "verified" ? `Verified in ledger ${outcome.ledger}; the account reread confirmed the trustline.` : outcome.message}</p>}
              {outcome?.status === "pending" && outcome.rejectionReason && <p>Horizon reason: {outcome.rejectionReason} This is diagnostic only; the exact hash decides.</p>}
              <div className="unsigned-preview__review">
                <button type="button" className="recipient-readiness__retry" disabled={busy} onClick={() => void check(false)}>Check exact hash</button>
                {outcome && ["verified", "failed", "expired"].includes(outcome.status) && <button type="button" className="recipient-readiness__retry" disabled={busy} onClick={() => void clear()}>Clear resolved trustline attempt</button>}
                {outcome?.status !== "verified" && outcome?.status !== "failed" && outcome?.status !== "mismatched" && outcome?.status !== "expired" && <button type="button" className="recipient-readiness__retry" disabled={busy} onClick={() => void check(true)}>{attempt.broadcastRequested ? "Retry same signed changeTrust" : "Submit signed changeTrust"}</button>}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

