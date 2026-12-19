"use client";
import { useEffect, useRef, useState } from "react";
import type { WalletAdapter } from "../../wallet/types";
import { MAX_DEPLOYMENT_FEE, clearVerifiedDeploymentAttempt, submitSmartWalletDeployment, SMART_WALLET_KEY, SMART_WALLET_WASM, WEBAUTHN_VERIFIER, parseSmartWallet, passkeyError, previewSmartWalletDeployment, readSmartWalletBalance, registerPublicPasskey, verifySmartWalletCreation, type DeploymentPreview, type SmartWalletRecord } from "../../lib/stellar/smart-wallet";

export function SmartWalletSetup({ payer, adapter }: { payer?: string; adapter: WalletAdapter }) {
  const [record, setRecord] = useState<SmartWalletRecord>();
  const [preview, setPreview] = useState<DeploymentPreview>();
  const [message, setMessage] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [signed, setSigned] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState(false);
  const [hash, setHash] = useState("");
  const [verified, setVerified] = useState<{ hash: string; ledger: number }>();
  const [balance, setBalance] = useState("");
  const current = useRef<AbortController | null>(null);
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      try {
        const stored = localStorage.getItem(SMART_WALLET_KEY);
        if (stored) {
          const restored = parseSmartWallet(JSON.parse(stored), location.hostname);
          setRecord(restored);
          const savedHash = localStorage.getItem(SMART_WALLET_KEY + ".hash") ?? "";
          setHash(savedHash);
          if (/^[0-9a-f]{64}$/.test(savedHash)) {
            const controller = new AbortController();
            current.current = controller;
            setBusy(true);
            void (async () => {
              try {
                const creation = await verifySmartWalletCreation(restored, savedHash, fetch, controller.signal);
                if (!live || controller.signal.aborted) return;
                setVerified(creation);
                await clearVerifiedDeploymentAttempt(restored, creation.hash, localStorage, controller.signal).catch(() => undefined);
                const refreshed = await readSmartWalletBalance(restored, fetch, controller.signal);
                if (live && !controller.signal.aborted) setBalance(refreshed);
              } catch { if (live && !controller.signal.aborted) setMessage("Fresh creation or balance evidence unavailable. Check again."); }
              finally { if (live && !controller.signal.aborted) setBusy(false); }
            })();
          }
        }
      } catch { setMessage("Saved wallet metadata could not be restored. No wallet is confirmed."); }
    });
    return () => { live = false; current.current?.abort(); };
  }, []);
  async function register() {
    if (!payer || !ack || busy || record) return;
    const controller = new AbortController(); current.current?.abort(); current.current = controller;
    setBusy(true); setMessage("");
    try {
      if (!await adapter.confirmActiveTestnetAccount(payer)) throw Error("Wallet changed");
      const next = await registerPublicPasskey(payer);
      if (controller.signal.aborted) return;
      if (localStorage.getItem(SMART_WALLET_KEY)) throw Error("A different tab already registered a passkey.");
      localStorage.setItem(SMART_WALLET_KEY, JSON.stringify(next));
      setRecord(next); setMessage("Passkey registered on this device. Contract address is prospective; not deployed.");
    } catch (e) { if (!controller.signal.aborted) setMessage(passkeyError(e)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function prepare() {
    if (!record || payer !== record.payer || busy) return;
    const controller = new AbortController(); current.current?.abort(); current.current = controller;
    setBusy(true); setPreview(undefined); setReviewed(false); setSigned(undefined); setMessage("");
    try {
      if (!await adapter.confirmActiveTestnetAccount(record.payer)) throw Error("Fee payer changed.");
      const next = await previewSmartWalletDeployment(record, fetch, controller.signal);
      if (!controller.signal.aborted) { setPreview(next); setMessage("Unsigned Testnet deployment prepared for maintainer review. Not signed or submitted."); }
    } catch { if (!controller.signal.aborted) setMessage("Deployment preview failed or was refused. No transaction sent."); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function sign() {
    if (!record || !preview || !reviewed || busy || !adapter.signReviewedSmartWalletDeployment || payer !== record.payer) return;
    const controller = new AbortController(); current.current?.abort(); current.current = controller;
    setBusy(true); setMessage(""); setSigned(undefined);
    try {
      const result = await adapter.signReviewedSmartWalletDeployment(preview, reviewed, controller.signal);
      if (!controller.signal.aborted) { setSigned(result); setMessage("Signed in the connected wallet. Not submitted."); }
    } catch { if (!controller.signal.aborted) setMessage("Deployment signature declined or failed. Nothing submitted."); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function submit() {
    if (!record || !preview || !signed || busy || payer !== record.payer) return;
    const controller = new AbortController(); current.current?.abort(); current.current = controller;
    setBusy(true); setMessage("");
    try {
      const original = await submitSmartWalletDeployment(preview, signed, () => adapter.confirmActiveTestnetAccount(record.payer), localStorage, controller.signal);
      if (!controller.signal.aborted) { setHash(original); setMessage("Submission requested. Creation is unconfirmed until independent verification."); setSigned(undefined); setPreview(undefined); }
    } catch { if (!controller.signal.aborted) setMessage("Submission blocked or unavailable. Check the original hash before trying any other transaction."); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function verify() {
    if (!record || busy) return;
    const controller = new AbortController(); current.current?.abort(); current.current = controller;
    setBusy(true); setVerified(undefined); setBalance(""); setMessage("");
    try {
      const result = await verifySmartWalletCreation(record, hash.trim().toLowerCase(), fetch, controller.signal);
      if (controller.signal.aborted) return;
      localStorage.setItem(SMART_WALLET_KEY + ".hash", result.hash);
      setVerified(result); setMessage("Independent Testnet creation evidence verified.");
      await clearVerifiedDeploymentAttempt(record, result.hash, localStorage, controller.signal).catch(() => undefined);
      try { const b = await readSmartWalletBalance(record, fetch, controller.signal); if (!controller.signal.aborted) setBalance(b); }
      catch { if (!controller.signal.aborted) setMessage("Wallet creation verified; XLM balance unavailable. Check again to refresh."); }
    } catch { if (!controller.signal.aborted) setMessage("Creation not established. Do not send funds to this address."); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <section className="workspace-card" aria-label="Passkey smart wallet" style={{ overflowWrap: "anywhere" }}>
    <h2>Passkey smart wallet · Testnet</h2>
    <p>Testnet only. The connected {adapter.name} G-account is the deployment fee payer. No relayer or private key is used. Losing every passkey can permanently lose access; recovery and spending are not supported.</p>
    {!record ? <><p>Register a passkey on your device to derive a prospective wallet address. Registration does not deploy it.</p>
      <label><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /> I understand the Testnet fee payer and passkey loss risk.</label>
      <button type="button" className="refresh-button" onClick={register} disabled={!ack || !payer || busy}>Register passkey</button>
      {!payer && <p>Connect a Testnet wallet first.</p>}</> : <>
      <p><strong>{verified ? "Confirmed contract address" : "Prospective contract address (not confirmed)"}</strong></p>
      <code>{record.address}</code>
      <p>Fee payer: <code>{record.payer}</code></p>
      {!verified && <button type="button" className="refresh-button" onClick={prepare} disabled={busy || payer !== record.payer}>Prepare unsigned deployment</button>}
      {preview && <div><h3>Deployment review</h3><p>Base fee: {preview.baseFee} stroops; resource fee: {preview.resourceFee} stroops (cap {MAX_DEPLOYMENT_FEE}).</p>
        <p>WASM: <code>{SMART_WALLET_WASM}</code></p><p>WebAuthn verifier: <code>{WEBAUTHN_VERIFIER}</code></p><p>Unsigned hash: <code>{preview.hash}</code></p>
        <label><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} disabled={!!signed || busy} /> I reviewed the exact Testnet deployment and fees.</label>
        <button type="button" className="refresh-button" disabled={!reviewed || busy || !!signed || !adapter.capabilities.signTransaction} onClick={sign}>Sign deployment in {adapter.name}</button>
        {signed && <button type="button" className="refresh-button" disabled={busy} onClick={submit}>Submit reviewed Testnet deployment</button>}</div>}
      <label htmlFor="wallet-deployment-hash">Public deployment transaction hash</label>
      <input id="wallet-deployment-hash" value={hash} onChange={e => { setHash(e.target.value); setVerified(undefined); setBalance(""); }} disabled={busy} autoComplete="off" />
      <button type="button" className="refresh-button" disabled={busy || !hash.trim()} onClick={verify}>Check creation and XLM balance</button>
      {verified && <><p>Verified creation at ledger {verified.ledger}.</p><p>XLM SAC balance: {balance || "Unavailable"}</p><p>Receiving requires the reviewed contract-payment flow (#98), not a classic G-address payment.</p><button className="refresh-button" type="button" onClick={() => void navigator.clipboard.writeText(record.address).catch(() => setMessage("Copy unavailable; select the public address manually."))}>Copy receiving address</button></>}
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
