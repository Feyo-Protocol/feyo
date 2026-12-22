"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WalletConnection } from "@/components/wallet/WalletConnection";
import { FreighterAdapter } from "@/wallet/freighter-adapter";
import { PanelBoundary } from "@/components/reliability/PanelBoundary";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";
import { StatusLink } from "@/components/reliability/StatusLink";
import { GroupPayment } from "@/components/payment/GroupPayment";
import { VerifiedPaymentReceipt } from "@/components/payment/VerifiedPaymentReceipt";
import { parseStellarDestination } from "@/lib/stellar/address";
import { STELLAR_TESTNET_PASSPHRASE } from "@/lib/stellar/network";
import { hasOtherTestnetAttempt, paymentBatchAttemptStorageKey, testnetAttemptStorageKeys } from "@/lib/stellar/attempt-keys";
import type { WalletState } from "@/wallet/types";
import {
  buildUnsignedTestnetPaymentBatch,
  clearResolvedTestnetPaymentBatchAttempt,
  confirmUnsignedTestnetPaymentBatchReview,
  parsePaymentBatchCsv,
  persistSignedTestnetPaymentBatchAttempt,
  readTestnetPaymentBatchAttempt,
  reconcilePersistedTestnetPaymentBatchAttempt,
  type BatchAttemptLookup,
  submitPersistedTestnetPaymentBatchAttempt,
  type BatchRowIssue,
  type SubmitPaymentBatchResult,
  type UnsignedTestnetBatchPreview,
} from "@/lib/payments/batch";

const SAMPLE = "recipient,amount,asset\nGCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ,1.25,XLM\nGA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ,2,XLM";

export default function BatchPayoutWorkspace() {
  const adapter = useMemo(() => new FreighterAdapter(), []);
  const [wallet, setWallet] = useState<WalletState>(adapter.getState());
  const source = wallet.status === "connected" && wallet.account?.network.networkPassphrase === STELLAR_TESTNET_PASSPHRASE && wallet.account.network.network.toUpperCase() === "TESTNET" ? wallet.account.address : undefined;
  const sessionKey = [wallet.status, wallet.account?.address, wallet.account?.network.network, wallet.account?.network.networkPassphrase].join(":");
  return <main className="workspace-shell batch-workspace">
    <header className="workspace-nav"><Link className="workspace-brand" href="/app"><span>f</span> feyo</Link><nav aria-label="Batch payout navigation"><Link href="/app">Workspace</Link><Link href="/app/recipients">Saved recipients</Link><Link href="/docs/payments">Payment docs</Link></nav><span className="network-pill"><i /> Stellar Testnet</span></header>
    <section className="workspace-heading"><div><p className="workspace-eyebrow">Multi-payment transaction · Testnet only</p><h1>Batch payouts</h1><p>Upload up to 100 classic payments, review every row, sign once, then verify every recipient row.</p></div></section>
    <section className="workspace-card" aria-labelledby="batch-wallet-title"><h2 id="batch-wallet-title">Connect Freighter</h2><PanelBoundary title="Wallet connection"><WalletConnection adapter={adapter} onStateChange={setWallet} /></PanelBoundary></section>
    <PanelBoundary title="Batch payment"><BatchSession key={sessionKey} source={source} adapter={adapter} /></PanelBoundary>
  </main>;
}

function BatchSession({ source, adapter }: { source?: string; adapter: FreighterAdapter }) {
  const { hideBalances } = usePrivacySettings();
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<UnsignedTestnetBatchPreview | null>(null);
  const [issues, setIssues] = useState<BatchRowIssue[]>([]);
  const [message, setMessage] = useState("");
  // True only after a network read failed; row problems and wallet refusals are not service problems.
  const [readFailed, setReadFailed] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SubmitPaymentBatchResult | null>(null);
  const [pendingAttempt, setPendingAttempt] = useState<BatchAttemptLookup | null>(null);
  const [conflict, setConflict] = useState(true);
  const action = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    if (!source) { setPendingAttempt(null); setConflict(true); return; }
    try {
      setPendingAttempt(readTestnetPaymentBatchAttempt(window.localStorage, source));
      setConflict(hasOtherTestnetAttempt(window.localStorage, source, paymentBatchAttemptStorageKey(source)));
    } catch { setPendingAttempt({ status: "invalid", message: "Browser storage unavailable; resolve existing attempts before continuing." }); setConflict(true); }
  }, [source]);
  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => { if (mounted) refresh(); });
    const changed = (event: StorageEvent) => {
      if (source && (event.key === null || testnetAttemptStorageKeys(source).includes(event.key))) {
        action.current?.abort(); action.current = null;
        setBusy(false); setPreview(null); setAcknowledged(false); setResult(null);
        setMessage("Saved transaction data changed in another tab. Check the exact hash before continuing."); refresh();
      }
    };
    window.addEventListener("storage", changed);
    return () => { mounted = false; action.current?.abort(); window.removeEventListener("storage", changed); };
  }, [refresh, source]);
  async function run(work: (signal: AbortSignal, current: () => boolean) => Promise<void>) {
    action.current?.abort();
    const controller = new AbortController(); action.current = controller;
    const current = () => action.current === controller && !controller.signal.aborted;
    setBusy(true); setMessage(""); setReadFailed(false);
    try { await work(controller.signal, current); }
    catch { if (current()) { setReadFailed(true); setMessage("The result is uncertain. Keep the saved attempt and check its exact hash before taking further action."); } }
    finally { if (current()) { setBusy(false); refresh(); } }
  }
  function cancel() {
    action.current?.abort(); action.current = null; setBusy(false); setPreview(null); setAcknowledged(false);
    setMessage("Stopped waiting. A wallet or network request may already have completed; keep any saved attempt and check its exact hash."); refresh();
  }
  async function loadFile(file?: File) {
    if (!file) return;
    if (file.size > 1_000_000) { setMessage("CSV files must be no larger than 1 MB."); return; }
    await run(async (_signal, current) => {
      const text = await file.text();
      if (!current()) return;
      setCsv(text); setPreview(null); setResult(null); setIssues([]); setAcknowledged(false);
      setMessage(`${file.name} loaded. Review the parsed rows before building.`);
    });
  }
  async function buildPreview() {
    if (!source || conflict || pendingAttempt?.status !== "empty") return;
    await run(async (signal, current) => {
      setIssues([]); setResult(null); setPreview(null); setAcknowledged(false);
      const built = await buildUnsignedTestnetPaymentBatch(source, csv, { signal });
      if (!current()) return;
      if (!built.ok) { setIssues(built.issues); setMessage(built.message); setReadFailed(!built.issues.length); }
      else { setPreview(built.preview); setMessage("Unsigned batch built and decoded. Review every row and total before signing."); }
    });
  }
  async function signAndSave() {
    if (!source || !preview || !acknowledged || conflict || pendingAttempt?.status !== "empty") return;
    await run(async (signal, current) => {
      const review = confirmUnsignedTestnetPaymentBatchReview(preview, { acknowledged: true });
      if (!review.ok) { setMessage(review.message); return; }
      if (hasOtherTestnetAttempt(window.localStorage, source, paymentBatchAttemptStorageKey(source)) || readTestnetPaymentBatchAttempt(window.localStorage, source).status !== "empty") { refresh(); setMessage("Resolve the existing transaction attempt first."); return; }
      const signed = await adapter.signReviewedBatch(review.review, { approved: true, signal });
      if (!current()) return;
      if (!signed.ok) { setMessage(signed.message); return; }
      const saved = await persistSignedTestnetPaymentBatchAttempt(review.review, signed.signedXdr, { storage: window.localStorage, signal });
      if (!current()) return;
      if (!saved.ok) { setMessage(saved.message); return; }
      setPreview(null); setAcknowledged(false); setResult(null);
      setMessage("Signed batch saved. Nothing submitted. Review the saved rows, then choose Submit saved batch.");
    });
  }
  async function checkOrSubmit(submit: boolean) {
    if (!source) return;
    await run(async (signal, current) => {
      const options = { storage: window.localStorage, source, signal };
      const outcome = submit
        ? await submitPersistedTestnetPaymentBatchAttempt({ ...options, confirmWallet: address => adapter.confirmActiveTestnetAccount(address) })
        : await reconcilePersistedTestnetPaymentBatchAttempt(options);
      if (!current()) return;
      // An uncertain follow-up must not erase an earlier mismatch warning.
      setResult(previous => previous?.status === "mismatched" && outcome.status !== "verified" && outcome.status !== "failed" ? previous : outcome);
      setMessage(outcome.status === "verified" ? "Every row was independently verified on Stellar Testnet." : outcome.status === "blocked" || outcome.status === "expired" ? outcome.message : "The original signed batch remains saved. An uncertain result is not a failed payment; check the exact hash before continuing.");
    });
  }
  async function clearResolvedAttempt() {
    if (!source || !result) return;
    if (!window.confirm("Clear the resolved local batch attempt? This cannot reverse a Testnet transaction.")) return;
    await run(async (_signal, current) => {
      const cleared = await clearResolvedTestnetPaymentBatchAttempt(window.localStorage, source, result);
      if (!current()) return;
      if (cleared) { setResult(null); setPreview(null); setMessage("Resolved batch attempt cleared from this browser."); }
      else setMessage("No current independent resolution permits clearing this attempt.");
    });
  }
  const parsed = csv ? parsePaymentBatchCsv(csv) : null;
  const saved = pendingAttempt?.status === "stored" ? pendingAttempt.attempt : null;
  const displayed = saved?.preview ?? preview;
  const previewRows = displayed?.rows ?? (parsed?.ok ? parsed.batch.rows : []);
  return <section className="workspace-card" aria-labelledby="batch-upload-title"><p className="card-kicker">02 / CSV</p><h2 id="batch-upload-title">Upload payment rows</h2>
    <p>Required header: <code>recipient,amount,asset</code>. Asset is <code>XLM</code> or <code>CODE:G_ISSUER</code>. Quoted CSV fields are supported. Any invalid row refuses the whole batch.</p>
    <GroupPayment disabled={busy || !!saved} connected={!!source} onRows={text => { setCsv(text); setPreview(null); setResult(null); setIssues([]); setAcknowledged(false); setMessage("Group rows added below. Build the preview to run every batch check."); }} />
    <label htmlFor="batch-file">CSV file</label><input id="batch-file" type="file" accept=".csv,text/csv" disabled={busy || !!saved} onChange={event => void loadFile(event.currentTarget.files?.[0])} />
    <label htmlFor="batch-csv">CSV contents</label><textarea id="batch-csv" rows={8} value={hideBalances ? "" : csv} disabled={busy || !!saved || hideBalances} placeholder={hideBalances ? "CSV contents hidden by your privacy setting. Turn hiding off to edit amounts." : SAMPLE} onChange={event => { setCsv(event.target.value); setPreview(null); setResult(null); setIssues([]); setAcknowledged(false); }}  />
    <div className="wallet-actions"><button className="refresh-button" type="button" disabled={busy || !!saved} onClick={() => { setCsv(SAMPLE); setPreview(null); setIssues([]); setResult(null); setAcknowledged(false); }}>Load sample</button><button className="wallet-button wallet-button-primary" type="button" disabled={!source || !csv.trim() || busy || conflict || pendingAttempt?.status !== "empty"} onClick={() => void buildPreview()}>{busy ? "Working…" : "Validate and build preview"}</button>{busy && <button className="refresh-button" type="button" onClick={cancel}>Stop waiting</button>}</div>
    {source && conflict && <p role="alert">An unresolved payment or claim blocks a new batch. Resolve it in the workspace first.</p>}
    {pendingAttempt?.status === "invalid" && <p role="alert">{pendingAttempt.message}</p>}
    {saved && <div role="alert"><p>A signed batch attempt is stored for this account (version 4). Resolve its Testnet status before creating another batch.</p><p>Exact transaction hash: <code>{saved.transactionHash}</code></p><p>{saved.broadcastRequested ? "Broadcast was requested; its outcome may still be uncertain." : "Saved before broadcast; no submission requested by this record."}</p><div className="wallet-actions"><button className="refresh-button" type="button" disabled={busy} onClick={() => void checkOrSubmit(false)}>Check exact hash</button><button className="wallet-button wallet-button-primary" type="button" disabled={busy || conflict || !!result && result.status !== "pending" && result.status !== "blocked"} onClick={() => void checkOrSubmit(true)}>{saved.broadcastRequested ? "Retry identical signed batch" : "Submit saved batch"}</button></div></div>}
    {!!issues.length && <div role="alert"><ul className="field-errors">{issues.map((issue, index) => <li key={`${issue.rowNumber}-${issue.field}-${index}`}>Row {issue.rowNumber} · {issue.field}: {issue.message}</li>)}</ul></div>}
    {previewRows.length > 0 && <div className="table-scroll" role="region" aria-label="Batch payment rows" tabIndex={0}><table><caption>{saved ? "Saved signed transaction rows" : preview ? "Decoded transaction rows — verify every recipient and amount" : "Parsed CSV rows — no transaction built yet"}</caption><thead><tr><th>CSV row</th><th>Recipient</th><th>Amount</th><th>Asset / issuer</th><th>Duplicate</th></tr></thead><tbody>{previewRows.map((row, index) => {
      const destination = parseStellarDestination(row.destination);
      return <tr key={`${row.rowNumber}-${index}`}><td>{row.rowNumber}</td><td><code>{row.destination}</code>{destination?.muxedId !== undefined && <p>Base account <code>{destination.baseAddress}</code> · ID {destination.muxedId}</p>}</td><td>{!preview && !saved && hideBalances ? "Hidden" : row.amount}</td><td>{row.asset.type === "native" ? "XLM" : `${row.asset.code} · ${row.asset.issuer}`}</td><td>{row.duplicateOf ? `Duplicate of row ${row.duplicateOf}` : "—"}</td></tr>;
    })}</tbody></table></div>}
    {displayed && <><h3>Totals and transaction fee</h3><ul>{displayed.totals.map((total, index) => <li key={index}>{total.amount} {total.asset.type === "native" ? "XLM" : `${total.asset.code} (${total.asset.issuer})`}</li>)}</ul><p>Total network fee: {displayed.totalFeeStroops} stroops · {displayed.rows.length} operations · expires at {new Date(Number(displayed.maxTime) * 1000).toLocaleTimeString()}</p></>}
    {preview && !saved && <><label><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} /> I reviewed every decoded destination, amount, asset, duplicate and total.</label><button className="wallet-button wallet-button-primary" type="button" disabled={!acknowledged || busy || conflict} onClick={() => void signAndSave()}>Sign once and save batch</button></>}
    {message && <p role="status">{message}</p>}
    {(result?.status === "pending" || readFailed) && <StatusLink />}
    {result?.status === "verified" && <div role="status"><h3>Verified per recipient</h3>{result.verification.evidence.map(evidence => <VerifiedPaymentReceipt key={evidence.operationId} evidence={evidence} />)}</div>}
    {result?.status === "mismatched" && <p role="alert">A ledger mismatch needs investigation. The saved attempt cannot be cleared or replaced. CSV rows: {result.verification.status === "mismatched" ? result.verification.rowIndexes.map(index => saved?.preview.rows[index]?.rowNumber ?? index + 2).join(", ") : "unknown"}</p>}
    {result && ["verified", "failed", "expired"].includes(result.status) && <button className="refresh-button" type="button" disabled={busy} onClick={() => void clearResolvedAttempt()}>Clear resolved local attempt</button>}
    <p className="wallet-description">A transaction succeeds or fails as a whole. Feyo requires a distinct successful payment operation for every row. Never upload secrets. Testnet only: no Mainnet, memos, account creation or splitting batches over 100 rows.</p>
  </section>;
}
