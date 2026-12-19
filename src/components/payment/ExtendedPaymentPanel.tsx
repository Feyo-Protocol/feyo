"use client";
import { withDeadline } from "@/lib/async/bounded";
import { testnetAttemptStorageKeys } from "@/lib/stellar/attempt-keys";
import { useEffect, useState, useRef } from "react";
import type { PaymentIntent } from "@/lib/payments/intent";
import type { WalletAdapter } from "@/wallet/types";
import { isContractDestination } from "@/lib/stellar/address";
import {
  buildExtendedPackage, summarizePackage, exportSigningPackage, importSigningPackage, collectExtendedSignatures,
  persistExtendedAttempt, readExtendedAttempt, summarizeExtendedAttempt, submitExtended, reconcileExtended, clearExtended,
  type ExtendedPackage, type ExtendedAttempt, type ExtendedOutcome,
} from "@/lib/stellar/extended-payment";

const bearerWarning = "Signed XDR is bearer authorization until expiry. Share only with intended co-signers through a private channel. Packages stay in your browser and are never sent to a Feyo server.";
const now = () => BigInt(Math.floor(Date.now() / 1000));

export function ExtendedPaymentPanel({ wallet, account, draft }: { wallet: WalletAdapter; account?: string; draft?: PaymentIntent }) {
  const [source, setSource] = useState(account ?? "");
  const [validity, setValidity] = useState(3600);
  const [pkg, setPkg] = useState<ExtendedPackage>();
  const [packageInput, setPackageInput] = useState("");
  const [signatureInput, setSignatureInput] = useState("");
  const [copies, setCopies] = useState<string[]>([]);
  const [signedCopy, setSignedCopy] = useState("");
  const [approved, setApproved] = useState(false);
  const [weight, setWeight] = useState<{ weight: number; threshold: number; signedBy: string[] }>();
  const [attempt, setAttempt] = useState<ExtendedAttempt>();
  const [outcome, setOutcome] = useState<ExtendedOutcome>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [exported, setExported] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function act(work: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const operation = new AbortController();
    controller.current = operation;
    setBusy(true);
    setMessage(""); setOutcome(undefined);
    try { await withDeadline(signal => work(signal), { signal: operation.signal, timeoutMs: 30_000 }); }
    catch (error) { if (!operation.signal.aborted) setMessage(error instanceof Error ? error.message : "Payment action refused"); }
    finally { if (controller.current === operation) { setBusy(false); controller.current = null; } }
  }
  function stop() {
    controller.current?.abort(); setApproved(false);
    setMessage("Stopped waiting. Preserve any saved attempt and check its original hash before retrying.");
  }
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key !== null && !testnetAttemptStorageKeys(source).includes(event.key)) return;
      controller.current?.abort(); setApproved(false); setCopies([]); setSignedCopy(""); setWeight(undefined); setOutcome(undefined);
      try { const stored = readExtendedAttempt(localStorage, source); setAttempt(stored.status === "stored" ? stored.attempt : undefined); } catch { /* Storage remains unavailable; signing fails closed below. */ }
      setMessage("Saved transaction data changed in another tab. Check the original hash before continuing.");
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [source]);
  function discardReview() {
    setPkg(undefined); setApproved(false); setCopies([]); setSignedCopy(""); setWeight(undefined); setExported(""); setSignatureInput(""); setOutcome(undefined);
  }
  function reset(next: ExtendedPackage) {
    setSource(summarizePackage(next, now()).source); setPkg(next); setApproved(false); setCopies([]); setSignedCopy(""); setWeight(undefined); setExported(""); setSignatureInput(""); setOutcome(undefined);
  }
  let summary: ReturnType<typeof summarizePackage> | undefined;
  try { if (pkg) summary = summarizePackage(pkg, now()); } catch { /* expired review */ }
  let savedSummary: ReturnType<typeof summarizeExtendedAttempt> | undefined;
  try { if (attempt) savedSummary = summarizeExtendedAttempt(attempt); } catch { /* Invalid saved data cannot authorize a broadcast. */ }
  const contract = !!draft && isContractDestination(draft.destination);
  return <section className="workspace-card extended-payment-panel" aria-labelledby="extended-payment-heading">
    <h2 id="extended-payment-heading">Shared-account and contract payments</h2>
    <p>Testnet only. Signing and submission are separate actions. Existing saved attempts must be resolved first.</p>
    <div className="draft-form">
      <label htmlFor="extended-source">Shared account source (G…)</label>
      <input id="extended-source" value={source} onChange={e => { setSource(e.target.value); discardReview(); setAttempt(undefined); setMessage("Source changed. Saved attempts remain stored; load the intended source before continuing."); }} disabled={busy} autoComplete="off" spellCheck={false}/>
      <label htmlFor="extended-validity">Shared payment validity</label>
      <select id="extended-validity" value={validity} onChange={e => { setValidity(Number(e.target.value)); discardReview(); setMessage("Validity changed. Build and review a new signing package."); }} disabled={busy || !!attempt}>
        <option value={900}>15 minutes</option><option value={3600}>1 hour</option><option value={86400}>24 hours (maximum)</option>
      </select>
      <button type="button" disabled={!draft || contract || !account || busy || !!attempt} onClick={() => void act(async signal => { const next = await buildExtendedPackage("shared", source, draft!, validity, { signal }); if (!signal.aborted) reset(next); })}>Build shared payment</button>
      <button type="button" disabled={!contract || !account || busy || !!attempt} onClick={() => void act(async signal => { const next = await buildExtendedPackage("contract", account!, draft!, 300, { signal }); if (!signal.aborted) reset(next); })}>Simulate contract payment</button>
      <label htmlFor="extended-package">Import shared signing package</label>
      <textarea id="extended-package" value={packageInput} onChange={e => setPackageInput(e.target.value)} disabled={busy} rows={3} spellCheck={false}/>
      <button type="button" disabled={!packageInput || busy || !!attempt} onClick={() => void act(async () => reset(importSigningPackage(packageInput, now())))}>Review imported package</button>
      <p className="extended-payment-warning">{bearerWarning}</p>
      {summary && pkg && <div className="extended-payment-review">
        <h3>Review {pkg.kind === "contract" ? "contract destination" : "shared-account payment"}</h3>
        <p>Unsigned · Not submitted</p>
        <dl>
          <div><dt>Source</dt><dd><code>{summary.source}</code></dd></div>
          <div><dt>Recipient {pkg.kind === "contract" ? "contract (C…)" : ""}</dt><dd><code>{summary.destination}</code></dd></div>
          <div><dt>Exact amount</dt><dd>{summary.amount} {summary.asset.code} ({summary.amountStroops} stroops)</dd></div>
          {summary.asset.type === "issued" && <div><dt>Issuer</dt><dd><code>{summary.asset.issuer}</code></dd></div>}
          <div><dt>Maximum fee (stroops)</dt><dd>{summary.feeStroops}</dd></div>
          {"contractId" in summary && <><div><dt>Derived Testnet SAC</dt><dd><code>{summary.contractId}</code></dd></div><div><dt>Base fee (stroops)</dt><dd>{summary.baseFee}</dd></div><div><dt>Resource fee (stroops)</dt><dd>{summary.resourceFee}</dd></div></>}
          <div><dt>Sequence</dt><dd>{summary.sequence}</dd></div>
          <div><dt>Expires UTC</dt><dd>{new Date(Number(summary.maxTime) * 1000).toISOString()}</dd></div>
        </dl>
        {pkg.kind === "shared" && <><button type="button" disabled={busy} onClick={() => void act(async () => setExported(exportSigningPackage(pkg, now())))}>Export signing package</button>{exported && <><label htmlFor="exported-package">Signing package (copy manually)</label><textarea id="exported-package" readOnly value={exported} rows={3}/><p>{bearerWarning}</p></>}</>}
        <label><input type="checkbox" checked={approved} disabled={busy} onChange={e => setApproved(e.target.checked)}/> I reviewed the exact transaction fields and expiry.</label>
        <button type="button" disabled={!approved || !account || !wallet.signReviewedExtended || busy || !!attempt} onClick={() => void act(async signal => {
          const signingSource = summarizePackage(pkg, now()).source;
          if (testnetAttemptStorageKeys(signingSource).some(key => localStorage.getItem(key) !== null)) throw Error("Resolve existing saved attempts before another signature.");
          const result = await wallet.signReviewedExtended!(pkg, { approved, signal });
          if (!result.ok) throw Error(result.message);
          if (signal.aborted) return;
          const list = pkg.kind === "shared" ? [...copies, result.signedXdr] : [result.signedXdr];
          const collected = await collectExtendedSignatures(pkg, list, { signal });
          if (!signal.aborted) { setCopies(list); setWeight(collected); setSignedCopy(result.signedXdr); setApproved(false); }
        })}>Sign reviewed package in {wallet.name}</button>
        {signedCopy && <><label htmlFor="signed-package">Signed package (copy manually)</label><textarea id="signed-package" readOnly value={signedCopy} rows={3}/><p>{bearerWarning}</p></>}
        {pkg.kind === "shared" && <><label htmlFor="cosignature">Import co-signer signed XDR</label><textarea id="cosignature" value={signatureInput} onChange={e => setSignatureInput(e.target.value)} rows={3} disabled={busy}/><button type="button" disabled={!signatureInput || busy || !!attempt} onClick={() => void act(async signal => {
          const list = [...copies, signatureInput.trim()];
          const collected = await collectExtendedSignatures(pkg, list, { signal });
          if (!signal.aborted) { setCopies(list); setWeight(collected); setSignatureInput(""); }
        })}>Add co-signer signature</button></>}
        {weight && <><p role="status">Signature weight {weight.weight} / {weight.threshold} required. {weight.weight < weight.threshold ? "Threshold not reached — submission refused." : "Threshold reached — save before submission."}</p><ul>{weight.signedBy.map(key => <li key={key}><code>{key}</code></li>)}</ul></>}
        <button type="button" disabled={!weight || weight.weight < weight.threshold || busy || !!attempt} onClick={() => void act(async signal => { const saved = await persistExtendedAttempt(pkg, copies, { storage: localStorage, signal }); if (!signal.aborted) setAttempt(saved); })}>Save signed attempt</button>
      </div>}
      {pkg && !summary && <p role="alert">This review expired. Do not reuse it.</p>}
      <button type="button" disabled={!source || busy} onClick={() => void act(async () => {
        const stored = readExtendedAttempt(localStorage, source);
        if (stored.status !== "stored") throw Error(stored.status === "invalid" ? "Saved attempt is invalid; do not overwrite it" : "No saved shared/contract attempt for this source");
        setAttempt(stored.attempt); setOutcome(undefined);
      })}>Load saved attempt for source</button>
      {attempt && <div>
        <h3>Saved attempt · {attempt.pkg.kind === "contract" ? "Contract payment" : "Shared payment"}</h3>
        <p>Original hash <code>{attempt.transactionHash}</code></p>
        {savedSummary && <div role="group" aria-label="Saved transaction details">
          <p>Fields decoded from the saved envelope. Settlement still requires an independent original-hash check.</p>
          <dl>
            <div><dt>Network</dt><dd>Stellar Testnet</dd></div>
            <div><dt>Source</dt><dd><code>{savedSummary.source}</code></dd></div>
            <div><dt>Recipient</dt><dd><code>{savedSummary.destination}</code></dd></div>
            <div><dt>Exact amount</dt><dd>{savedSummary.amount} {savedSummary.asset.code} ({savedSummary.amountStroops} stroops)</dd></div>
            {savedSummary.asset.type === "issued" && <div><dt>Issuer</dt><dd><code>{savedSummary.asset.issuer}</code></dd></div>}
            <div><dt>Maximum fee (stroops)</dt><dd>{savedSummary.feeStroops}</dd></div>
            <div><dt>Expires UTC</dt><dd>{new Date(Number(savedSummary.maxTime) * 1000).toISOString()}</dd></div>
          </dl>
        </div>}
        <p>{attempt.broadcastRequested ? "Broadcast requested — not settlement evidence" : "Saved · Not submitted"}</p>
        <button type="button" disabled={busy || !account} onClick={() => void act(async signal => {
          const next = await submitExtended(attempt, { storage: localStorage, signal, signer: account!, confirmWallet: () => wallet.confirmActiveTestnetAccount(account!) });
          if (!signal.aborted) { setOutcome(next); const saved = readExtendedAttempt(localStorage, attempt.source); if (saved.status === "stored") setAttempt(saved.attempt); }
        })}>Submit saved attempt</button>
        <button type="button" disabled={busy} onClick={() => void act(async signal => { const next = await reconcileExtended(attempt, { signal }); if (!signal.aborted) setOutcome(next); })}>Check original hash</button>
        <button type="button" disabled={busy} onClick={() => void act(async signal => { const next = await clearExtended(attempt, { storage: localStorage, signal }); if (!signal.aborted) { setOutcome(next); setAttempt(undefined); } })}>Clear independently resolved attempt</button>
      </div>}
      {outcome && <div role="status"><strong>{outcome.status === "verified" ? "Verified · Testnet" : outcome.status}</strong><p>{outcome.message}</p>{outcome.ledger && <p>Ledger {outcome.ledger}</p>}<code>{outcome.transactionHash}</code></div>}
      {message && <p role="alert">{message}</p>}
      {busy && <><p role="status">Checking payment context…</p><button type="button" onClick={stop}>Stop extended payment request</button></>}
    </div>
  </section>;
}
