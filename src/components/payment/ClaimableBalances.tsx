"use client";

import { useEffect, useRef, useState } from "react";
import { prepareClaim, readClaimAttempt, resolveClaimAttempt, saveClaimAttempt, type ClaimPreview } from "@/lib/stellar/claim-attempt";
import type { WalletAdapter } from "@/wallet/types";
import { paymentAttemptStorageKey } from "@/lib/stellar/attempt-keys";
import { evaluateClaimCondition, fetchTestnetClaimableBalances, type ClaimableBalance } from "@/lib/stellar/claimable-balances";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";

export function ClaimableBalances({ address, walletAdapter }: { address?: string; walletAdapter: WalletAdapter }) {
  const [rows, setRows] = useState<ClaimableBalance[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<ClaimPreview | null>(null);
  const [approved, setApproved] = useState(false);
  const [savedHash, setSavedHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [attemptChecked, setAttemptChecked] = useState(false);
  const claimAbort = useRef<AbortController | null>(null);
  const loadAbort = useRef<AbortController | null>(null);
  const [nowSeconds, setNowSeconds] = useState(BigInt(0));
  useEffect(() => {
    const timer = setInterval(() => setNowSeconds(BigInt(Math.floor(Date.now() / 1000))), 1000);
    return () => { clearInterval(timer); loadAbort.current?.abort(); claimAbort.current?.abort(); };
  }, [address]);
  async function load(next: string | null) {
    if (!address || loading) return;
    const controller = new AbortController();
    loadAbort.current?.abort();
    loadAbort.current = controller;
    setLoading(true); setMessage("");
    const result = await fetchTestnetClaimableBalances(address, { cursor: next ?? undefined, signal: controller.signal });
    if (controller.signal.aborted) return;
    setNowSeconds(BigInt(Math.floor(Date.now() / 1000)));
    setLoading(false);
    if (!result.ok) { setMessage(result.error); return; }
    setRows(before => {
      const known = new Set(next ? before.map(item => item.id) : []);
      return [...(next ? before : []), ...result.value.balances.filter(item => !known.has(item.id))];
    });
    setCursor(result.value.nextCursor);
    if (!result.value.balances.length) setMessage("No more claimable balances were reported for this Testnet account.");
  }
  function refreshAttempt() {
    if (!address) return;
    const stored = readClaimAttempt(window.localStorage, address);
    setAttemptChecked(true);
    setSavedHash(stored.ok ? stored.value?.preview.hash ?? "" : "Stored attempt invalid");
    if (!stored.ok) setMessage(stored.message);
  }
  async function prepare(row: ClaimableBalance) {
    if (!address || busy) return;
    setBusy(true); setMessage(""); setApproved(false); setPreview(null);
    const controller = new AbortController(); claimAbort.current = controller;
    try {
      const stored = readClaimAttempt(window.localStorage, address);
      if (!stored.ok || stored.value || window.localStorage.getItem(paymentAttemptStorageKey(address)) !== null) {
        refreshAttempt(); setMessage("Resolve the existing saved claim or payment before preparing another."); return;
      }
      const result = await prepareClaim(address, row, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (result.ok) setPreview(result.value); else setMessage(result.message);
    } catch { setMessage("Browser storage or Testnet preflight unavailable."); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function sign() {
    if (!preview || !approved || busy || !walletAdapter.signReviewedClaim) return;
    const controller = new AbortController(); claimAbort.current = controller;
    setBusy(true); setMessage("");
    try {
      const current = readClaimAttempt(window.localStorage, preview.source);
      if (!current.ok || current.value || window.localStorage.getItem(paymentAttemptStorageKey(preview.source)) !== null) { refreshAttempt(); setMessage("Resolve the existing saved claim or payment first. Nothing was signed."); return; }
      const result = await walletAdapter.signReviewedClaim(preview, approved, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!result.ok) { setMessage(result.message); return; }
      const saved = await saveClaimAttempt(window.localStorage, preview, result.value);
      if (controller.signal.aborted) return;
      if (!saved.ok) { setMessage(saved.message); return; }
      setPreview(null); setApproved(false); refreshAttempt();
      setMessage("Claim signed and saved. Not submitted. Review the hash before choosing Submit claim.");
    } catch { setMessage("Unable to save claim. Nothing was submitted."); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function resolve(submit: boolean) {
    if (!address || busy) return;
    const controller = new AbortController(); claimAbort.current = controller;
    setBusy(true); setMessage("");
    try {
      const result = await resolveClaimAttempt(window.localStorage, address, submit, () => walletAdapter.confirmActiveTestnetAccount(address), { signal: controller.signal });
      if (controller.signal.aborted) return;
      refreshAttempt();
      setMessage(!result.ok ? result.message : result.value === "confirmed" ? "Claim confirmed on Testnet by exact transaction hash." : result.value === "failed" ? "The exact transaction failed on Testnet." : result.value === "expired" ? "Claim expired; ledger and repeated exact-hash lookups confirm absence." : "Claim result is uncertain. Check the original hash again; do not create a replacement.");
    } catch { setMessage("Claim result uncertain. Keep the saved hash and check again."); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <section className="workspace-card" aria-label="Claimable balances">
    <div className="card-heading"><div><p className="card-kicker">CLAIMABLE BALANCES</p><h2>Funds awaiting a claim</h2></div></div>
    <p>Testnet Horizon balances. Inspect the exact asset and condition before explicitly reviewing and signing a claim. Signing and submission are separate actions.</p>
    {!address ? <p>Connect a Testnet wallet to look up its claimable balances.</p> : <>
      <button type="button" className="refresh-button" disabled={loading} onClick={() => { refreshAttempt(); void load(null); }}>
        {loading ? "Loading…" : "Check claimable balances"}
      </button>
      {rows.map(row => {
        const status = evaluateClaimCondition(row.condition, row.createdAt, nowSeconds);
        return <article key={row.id} style={{ borderTop: "1px solid var(--line)", padding: "12px 0", overflowWrap: "anywhere" }}>
          <strong><SensitiveAmount value={row.amount} unit={row.asset.code} /></strong>
          <p>Asset issuer: {row.asset.issuer ?? "Native XLM"}</p>
          <p>Balance ID: <code>{row.id}</code></p>
          <p>Sponsor: <code>{row.sponsor}</code></p>
          <p>Condition: <strong>{status.state === "can_claim_now" ? "Can claim now (as of this second)" :
            status.state === "can_claim_from" ? "Can claim from Unix second " + status.timestamp :
            status.state === "expired" ? "Expired or currently impossible" : "Not supported"}</strong></p>
          <p>Unknown issued assets may be spam; do not add trustlines to claim them.</p>
          <button type="button" className="refresh-button" disabled={busy || !!savedHash || status.state !== "can_claim_now"} onClick={() => void prepare(row)}>Review claim</button>
        </article>;
      })}
      {cursor && <button type="button" className="refresh-button" disabled={loading} onClick={() => void load(cursor)}>Load more</button>}
      {!attemptChecked && <button type="button" className="refresh-button" onClick={refreshAttempt}>Check saved claim</button>}
      {preview && <section aria-label="Review claim">
        <h3>Review one claim · Testnet</h3>
        <p>Not signed · Not submitted</p>
        <dl><dt>Source</dt><dd>{preview.source}</dd><dt>Balance ID</dt><dd>{preview.balance.id}</dd><dt>Amount</dt><dd>{preview.balance.amount} {preview.balance.asset.code}</dd><dt>Issuer</dt><dd>{preview.balance.asset.issuer ?? "Native XLM"}</dd><dt>Operation</dt><dd>claimClaimableBalance</dd><dt>Fee bid (stroops)</dt><dd>{preview.fee}</dd><dt>Sequence</dt><dd>{preview.sequence}</dd><dt>Expiry (UTC)</dt><dd>{new Date(Number(preview.expires) * 1000).toISOString()}</dd><dt>Transaction hash</dt><dd>{preview.hash}</dd></dl>
        <label><input type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)} /> I reviewed this exact claim and fee.</label>
        <button type="button" className="refresh-button" disabled={busy || !approved} onClick={() => void sign()}>Sign claim in {walletAdapter.name}</button>
      </section>}
      {savedHash && <section aria-label="Saved claim">
        <h3>Saved claim attempt</h3><p style={{ overflowWrap: "anywhere" }}>{savedHash}</p>
        <button type="button" className="refresh-button" disabled={busy} onClick={() => void resolve(true)}>Submit claim</button>
        <button type="button" className="refresh-button" disabled={busy} onClick={() => void resolve(false)}>Check claim result</button>
      </section>}
      {message && <p role="status">{message}</p>}
    </>}
  </section>;
}
