"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { WalletConnection } from "@/components/wallet/WalletConnection";
import { FreighterAdapter } from "@/wallet/freighter-adapter";
import type { WalletState } from "@/wallet/types";
import {
  buildUnsignedTestnetPaymentBatch,
  clearResolvedTestnetPaymentBatchAttempt,
  confirmUnsignedTestnetPaymentBatchReview,
  parsePaymentBatchCsv,
  persistSignedTestnetPaymentBatchAttempt,
  readTestnetPaymentBatchAttempt,
  submitPersistedTestnetPaymentBatchAttempt,
  type BatchRowIssue,
  type SubmitPaymentBatchResult,
  type UnsignedTestnetBatchPreview,
} from "@/lib/payments/batch";

const SAMPLE = "recipient,amount,asset\nGCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ,1.25,XLM\nGA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ,2,XLM";

export default function BatchPayoutWorkspace() {
  const adapter = useMemo(() => new FreighterAdapter(), []);
  const [wallet, setWallet] = useState<WalletState>(adapter.getState());
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<UnsignedTestnetBatchPreview | null>(null);
  const [issues, setIssues] = useState<BatchRowIssue[]>([]);
  const [message, setMessage] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SubmitPaymentBatchResult | null>(null);

  const source = wallet.status === "connected" ? wallet.account?.address : undefined;
  const pendingAttempt = source && typeof window !== "undefined" ? readTestnetPaymentBatchAttempt(window.localStorage, source) : null;

  async function loadFile(file?: File) {
    if (!file) return;
    if (file.size > 1_000_000) { setMessage("CSV files must be no larger than 1 MB."); return; }
    try { setCsv(await file.text()); setPreview(null); setResult(null); setIssues([]); setMessage(`${file.name} loaded. Review the parsed rows before building.`); }
    catch { setMessage("The selected CSV could not be read."); }
  }

  async function buildPreview() {
    if (!source) { setMessage("Connect Freighter on Stellar Testnet first."); return; }
    setBusy(true); setMessage(""); setIssues([]); setResult(null); setAcknowledged(false);
    try {
      const built = await buildUnsignedTestnetPaymentBatch(source, csv);
      if (!built.ok) { setIssues(built.issues); setMessage(built.message); setPreview(null); }
      else { setPreview(built.preview); setMessage("Unsigned batch built and decoded. Review every row and total before signing."); }
    } catch { setMessage("Batch build failed safely. No transaction was signed or submitted."); }
    finally { setBusy(false); }
  }

  async function retrySavedAttempt() {
    if (!source) return;
    setBusy(true);
    try {
      const retried = await submitPersistedTestnetPaymentBatchAttempt({ storage: window.localStorage, source, confirmWallet: (address) => adapter.confirmActiveTestnetAccount(address) });
      setResult(retried);
      setMessage(retried.status === "verified" ? "Every row in the saved batch was verified." : retried.status === "blocked" ? retried.message : "The saved signed batch remains unresolved. Do not sign a replacement.");
    } catch { setMessage("Could not resolve the saved attempt. Keep it stored and investigate before signing again."); }
    finally { setBusy(false); }
  }

  function clearResolvedAttempt() {
    if (!source || !result || !["verified", "failed", "mismatched"].includes(result.status)) return;
    if (!window.confirm("Clear the resolved local batch attempt? This only removes the local record; it cannot reverse a Testnet transaction.")) return;
    if (clearResolvedTestnetPaymentBatchAttempt(window.localStorage, source, result.status as "verified" | "failed" | "mismatched")) {
      setResult(null);
      setPreview(null);
      setMessage("Resolved batch attempt cleared from this browser.");
    } else setMessage("Could not clear the resolved attempt from browser storage.");
  }

  async function signAndSubmit() {
    if (!preview || !source || !acknowledged) return;
    setBusy(true); setMessage("");
    try {
      const review = confirmUnsignedTestnetPaymentBatchReview(preview, { acknowledged: true });
      if (!review.ok) { setMessage(review.message); return; }
      const signed = await adapter.signReviewedBatch(review.review, { approved: true });
      if (!signed.ok) { setMessage(signed.message); return; }
      const saved = await persistSignedTestnetPaymentBatchAttempt(preview, signed.signedXdr, { storage: window.localStorage });
      if (!saved.ok) { setMessage(saved.message); return; }
      setMessage("Signed batch saved before broadcast. Checking the exact transaction and every operation on Testnet…");
      const submitted = await submitPersistedTestnetPaymentBatchAttempt({
        storage: window.localStorage,
        source,
        confirmWallet: (address) => adapter.confirmActiveTestnetAccount(address),
      });
      setResult(submitted);
      if (submitted.status === "blocked") setMessage(submitted.message);
      else if (submitted.status === "verified") setMessage("Every row was verified against a distinct successful operation on Stellar Testnet.");
      else if (submitted.status === "pending") setMessage("The submission result is not yet conclusive. The signed batch remains saved; do not sign a replacement.");
      else setMessage("The transaction is on-ledger, but one or more batch rows failed or did not match exactly.");
    } catch { setMessage("The signing or submission result is uncertain. Check the saved attempt before taking further action."); }
    finally { setBusy(false); }
  }

  const parsed = csv ? parsePaymentBatchCsv(csv) : null;
  const previewRows = preview?.rows ?? (parsed?.ok ? parsed.batch.rows : []);

  return <main className="workspace-shell">
    <header className="workspace-nav"><Link className="workspace-brand" href="/app"><span>f</span> feyo</Link><nav aria-label="Batch payout navigation"><Link href="/app">Workspace</Link><Link href="/docs/payments">Payment docs</Link></nav><span className="network-pill"><i /> Stellar Testnet</span></header>
    <section className="workspace-heading"><div><p className="workspace-eyebrow">Multi-payment transaction · Testnet only</p><h1>Batch payouts</h1><p>Upload up to 100 classic payments, review every decoded operation, sign once, then verify every recipient row.</p></div><div className="workspace-heading-meta"><span className="meta-label">SAFETY</span><strong>All-or-nothing</strong><small>No Mainnet or account creation</small></div></section>
    <section className="workspace-card" aria-labelledby="batch-wallet-title"><div className="card-heading"><div><p className="card-kicker">01 / ACCOUNT</p><h2 id="batch-wallet-title">Connect Freighter</h2></div></div><WalletConnection adapter={adapter} onStateChange={setWallet} /></section>
    <section className="workspace-card" aria-labelledby="batch-upload-title"><p className="card-kicker">02 / CSV</p><h2 id="batch-upload-title">Upload payment rows</h2>
      <p>Required header: <code>recipient,amount,asset</code>. Asset is <code>XLM</code> or <code>CODE:G_ISSUER</code>. Quoted CSV fields are supported. Any invalid row refuses the whole batch.</p>
      <label htmlFor="batch-file">CSV file</label><input id="batch-file" type="file" accept=".csv,text/csv" onChange={(event) => void loadFile(event.currentTarget.files?.[0])} />
      <label htmlFor="batch-csv">CSV contents</label><textarea id="batch-csv" rows={8} value={csv} onChange={(event) => { setCsv(event.target.value); setPreview(null); setResult(null); setIssues([]); }} placeholder={SAMPLE} />
      <div className="wallet-actions"><button className="refresh-button" type="button" onClick={() => { setCsv(SAMPLE); setPreview(null); setIssues([]); setResult(null); }}>Load sample</button><button className="wallet-button wallet-button-primary" type="button" disabled={!source || !csv.trim() || busy || pendingAttempt?.status === "stored" || pendingAttempt?.status === "invalid"} onClick={() => void buildPreview()}>{busy ? "Working…" : "Validate and build preview"}</button></div>
      {source && pendingAttempt?.status === "stored" && <div role="alert"><p>A signed batch attempt is already stored for this account (version 4). Resolve its Testnet status before creating another batch.</p><button className="refresh-button" type="button" disabled={busy} onClick={() => void retrySavedAttempt()}>Retry the same signed batch and verify</button></div>}
      {source && pendingAttempt?.status === "invalid" && <p role="alert">{pendingAttempt.message}</p>}
      {!!issues.length && <ul className="field-errors" role="alert">{issues.map((issue, index) => <li key={`${issue.rowNumber}-${issue.field}-${index}`}>Row {issue.rowNumber} · {issue.field}: {issue.message}</li>)}</ul>}
      {previewRows.length > 0 && <div className="table-scroll"><table><caption>{preview ? "Decoded transaction rows — verify every recipient and amount" : "Parsed CSV rows — no transaction built yet"}</caption><thead><tr><th>CSV row</th><th>Recipient</th><th>Amount</th><th>Asset / issuer</th><th>Duplicate</th></tr></thead><tbody>{previewRows.map((row, index) => <tr key={`${row.rowNumber}-${index}`}><td>{row.rowNumber}</td><td><code>{row.destination}</code></td><td>{row.amount}</td><td>{row.asset.type === "native" ? "XLM" : `${row.asset.code} · ${row.asset.issuer}`}</td><td>{row.duplicateOf ? `Duplicate of row ${row.duplicateOf}` : "—"}</td></tr>)}</tbody></table></div>}
      {preview && <><h3>Totals and transaction fee</h3><ul>{preview.totals.map((total, index) => <li key={index}>{total.amount} {total.asset.type === "native" ? "XLM" : `${total.asset.code} (${total.asset.issuer})`}</li>)}</ul><p>Total network fee: {preview.totalFeeStroops} stroops · {preview.rows.length} operations · expires at {new Date(Number(preview.maxTime) * 1000).toLocaleTimeString()}</p>
        <label><input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} /> I reviewed every decoded destination, amount, asset, duplicate and total.</label>
        <button className="wallet-button wallet-button-primary" type="button" disabled={!acknowledged || busy} onClick={() => void signAndSubmit()}>{busy ? "Signing / checking…" : "Sign once and submit this batch"}</button></>}
      {message && <p role="status">{message}</p>}
      {result?.status === "verified" && result.verification.status === "verified" && <div role="status"><h3>Verified per recipient</h3><ul>{result.verification.evidence.map((evidence) => <li key={evidence.operationId}>CSV row operation {evidence.operationId}: {evidence.destination} · {evidence.amountStroops} stroops</li>)}</ul></div>}
      {result?.status === "mismatched" && <p role="alert">Rows requiring investigation (CSV row numbers): {result.verification.status === "mismatched" ? result.verification.rowIndexes.map((index) => preview?.rows[index]?.rowNumber ?? index + 2).join(", ") : "unknown"}</p>}
      {result && ["verified", "failed", "mismatched"].includes(result.status) && <button className="refresh-button" type="button" onClick={clearResolvedAttempt}>Clear resolved local attempt</button>}
      <p className="wallet-description">A transaction succeeds or fails as a whole. A successful transaction is not enough: Feyo checks that each expected row maps to a distinct payment operation. Never upload secrets. This Testnet-only workflow does not support Mainnet, memos or splitting batches over 100 rows.</p>
    </section>
  </main>;
}
