"use client";
import { useEffect, useRef, useState } from "react";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { withDeadline } from "../../lib/async/bounded";
import { testnetAttemptStorageKeys } from "../../lib/stellar/attempt-keys";
import type { WalletAdapter } from "../../wallet/types";
import { MAX_DEPLOYMENT_FEE, clearVerifiedDeploymentAttempt, submitSmartWalletDeployment, SMART_WALLET_KEY, SMART_WALLET_WASM, WEBAUTHN_VERIFIER, parseSmartWallet, readSmartWalletDeploymentHash, passkeyError, previewSmartWalletDeployment, readSmartWalletBalance, registerPublicPasskey, verifySmartWalletCreation, type DeploymentPreview, type SmartWalletRecord } from "../../lib/stellar/smart-wallet";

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
          const savedHash = readSmartWalletDeploymentHash(localStorage, restored);
          setHash(savedHash);
          if (/^[0-9a-f]{64}$/.test(savedHash)) {
            const controller = new AbortController();
            current.current = controller;
            setBusy(true);
            void withDeadline(async signal => {
              const creation = await verifySmartWalletCreation(restored, savedHash, fetch, signal);
              if (!live || signal.aborted) return;
              setVerified(creation);
              await clearVerifiedDeploymentAttempt(restored, creation.hash, localStorage, signal).catch(() => undefined);
              const refreshed = await readSmartWalletBalance(restored, fetch, signal);
              if (live && !signal.aborted) setBalance(refreshed);
            }, { signal: controller.signal, timeoutMs: 30_000 }).catch(() => {
              if (live && !controller.signal.aborted) setMessage("Fresh creation or balance evidence unavailable. Check again.");
            }).finally(() => {
              if (live && current.current === controller) { current.current = null; setBusy(false); }
            });
          }
        }
      } catch { setMessage("Saved wallet metadata could not be restored. No wallet is confirmed."); }
    });
    return () => { live = false; current.current?.abort(); };
  }, []);
  async function act(work: (signal: AbortSignal) => Promise<void>, errorText: (error: unknown) => string) {
    if (current.current) return;
    const controller = new AbortController(); current.current = controller;
    setBusy(true); setMessage("");
    try { await withDeadline(work, { signal: controller.signal, timeoutMs: 30_000 }); }
    catch (error) { if (!controller.signal.aborted) setMessage(errorText(error)); }
    finally { if (current.current === controller) { current.current = null; setBusy(false); } }
  }
  function stop(message = "Stopped waiting. Preserve the original deployment hash and check it before another transaction.") {
    current.current?.abort(); current.current = null; setBusy(false);
    setPreview(undefined); setSigned(undefined); setReviewed(false); setVerified(undefined); setBalance("");
    if (record) { try { setHash(readSmartWalletDeploymentHash(localStorage, record)); } catch { /* Keep the original record for recovery. */ } }
    setMessage(message);
  }
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      const owners = [payer, record?.payer].filter((x): x is string => !!x);
      if (event.key !== null && event.key !== SMART_WALLET_KEY && event.key !== SMART_WALLET_KEY + ".hash" &&
          !owners.some(owner => testnetAttemptStorageKeys(owner).includes(event.key!))) return;
      current.current?.abort(); current.current = null; setBusy(false);
      setPreview(undefined); setSigned(undefined); setReviewed(false); setVerified(undefined); setBalance("");
      try {
        const raw = localStorage.getItem(SMART_WALLET_KEY);
        const next = raw ? parseSmartWallet(JSON.parse(raw), location.hostname) : undefined;
        setRecord(next); setHash(next ? readSmartWalletDeploymentHash(localStorage, next) : "");
      } catch { setRecord(undefined); setHash(""); }
      setMessage("Saved wallet or transaction data changed in another tab. Review again and independently check the original hash.");
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [payer, record?.payer]);
  function requireNoAttempt(source: string) {
    if (testnetAttemptStorageKeys(source).some(key => localStorage.getItem(key) !== null)) throw Error("Resolve the existing saved transaction before another deployment authorization.");
  }
  async function register() {
    if (!payer || !ack || busy || record) return;
    await act(async signal => {
      if (!await adapter.confirmActiveTestnetAccount(payer) || signal.aborted) throw Error("Wallet changed");
      const next = await registerPublicPasskey(payer, signal);
      if (!await adapter.confirmActiveTestnetAccount(payer)) throw Error("Wallet changed");
      if (signal.aborted) return;
      if (localStorage.getItem(SMART_WALLET_KEY) !== null) throw Error("A different tab already registered a passkey.");
      const raw = JSON.stringify(next); localStorage.setItem(SMART_WALLET_KEY, raw);
      if (localStorage.getItem(SMART_WALLET_KEY) !== raw) throw Error("Public wallet metadata could not be saved");
      setRecord(next); setMessage("Passkey registered on this device. Contract address is prospective; not deployed.");
    }, passkeyError);
  }
  async function prepare() {
    if (!record || payer !== record.payer || busy) return;
    setPreview(undefined); setReviewed(false); setSigned(undefined);
    await act(async signal => {
      requireNoAttempt(record.payer);
      if (!await adapter.confirmActiveTestnetAccount(record.payer) || signal.aborted) throw Error("Fee payer changed");
      const next = await previewSmartWalletDeployment(record, fetch, signal);
      if (!signal.aborted) { setPreview(next); setMessage("Unsigned Testnet deployment prepared for maintainer review. Not signed or submitted."); }
    }, () => "Deployment preview failed or was refused. Resolve existing attempts and recheck the wallet. No transaction sent.");
  }
  async function sign() {
    if (!record || !preview || !reviewed || busy || !adapter.signReviewedSmartWalletDeployment || payer !== record.payer) return;
    setSigned(undefined);
    await act(async signal => {
      requireNoAttempt(record.payer);
      const result = await adapter.signReviewedSmartWalletDeployment!(preview, reviewed, signal);
      if (!signal.aborted) { setSigned(result); setMessage("Signed in the connected wallet. Not submitted."); }
    }, () => "Deployment signature declined, timed out or changed. Nothing submitted; resolve saved attempts before authorizing again.");
  }
  async function submit() {
    if (!record || !preview || !signed || busy || payer !== record.payer) return;
    await act(async signal => {
      const original = await submitSmartWalletDeployment(preview, signed, () => adapter.confirmActiveTestnetAccount(record.payer), localStorage, signal);
      if (!signal.aborted) { setHash(original); setMessage("Submission requested. Creation is unconfirmed until independent verification."); setSigned(undefined); setPreview(undefined); }
    }, () => {
      try { setHash(readSmartWalletDeploymentHash(localStorage, record)); } catch { /* Preserve unresolved data. */ }
      return "Submission blocked or unavailable. Check the original hash before trying any other transaction.";
    });
  }
  async function verify() {
    if (!record || busy) return;
    setVerified(undefined); setBalance("");
    await act(async signal => {
      const result = await verifySmartWalletCreation(record, hash.trim().toLowerCase(), fetch, signal);
      if (signal.aborted) return;
      localStorage.setItem(SMART_WALLET_KEY + ".hash", result.hash);
      setVerified(result); setMessage("Independent Testnet creation evidence verified.");
      await clearVerifiedDeploymentAttempt(record, result.hash, localStorage, signal).catch(() => undefined);
      try { const value = await readSmartWalletBalance(record, fetch, signal); if (!signal.aborted) setBalance(value); }
      catch { if (!signal.aborted) setMessage("Wallet creation verified; XLM balance unavailable. Check again to refresh."); }
    }, () => "Creation not established. Do not send funds to this address.");
  }
  return <section className="workspace-card" aria-label="Passkey smart wallet" style={{ overflowWrap: "anywhere" }}>
    <h2>Passkey smart wallet · Testnet</h2>
    <p>Testnet only. The connected {adapter.name} G-account is the deployment fee payer. No relayer or private key is used. Losing every passkey can permanently lose access; recovery and spending are not supported.</p>
    {!record ? <><p>Register a passkey on your device to derive a prospective wallet address. Registration does not deploy it.</p>
      <label><input type="checkbox" checked={ack} disabled={busy} onChange={e => setAck(e.target.checked)} /> I understand the Testnet fee payer and passkey loss risk.</label>
      <button type="button" className="refresh-button" onClick={register} disabled={!ack || !payer || busy}>Register passkey</button>
      {!payer && <p>Connect a Testnet wallet first.</p>}</> : <>
      <p><strong>{verified ? "Confirmed contract address" : "Prospective contract address (not confirmed)"}</strong></p>
      <code>{record.address}</code>
      <p>Fee payer: <code>{record.payer}</code></p>
      <p>Only public registration metadata is saved in this browser. Deployment publishes the public signer fields on Testnet. Encrypted transaction backups do not restore the passkey or its registration metadata.</p>
      {!verified && <button type="button" className="refresh-button" onClick={prepare} disabled={busy || payer !== record.payer}>Prepare unsigned deployment</button>}
      {preview && <div><h3>Deployment review</h3><p>Base fee: {preview.baseFee} stroops; resource fee: {preview.resourceFee} stroops (cap {MAX_DEPLOYMENT_FEE}).</p>
        <p>WASM: <code>{SMART_WALLET_WASM}</code></p><p>WebAuthn verifier: <code>{WEBAUTHN_VERIFIER}</code></p><p>Unsigned hash: <code>{preview.hash}</code></p><p>Expires UTC: {new Date(Number(preview.maxTime) * 1000).toISOString()}</p><details><summary>Unsigned deployment envelope</summary><textarea aria-label="Unsigned deployment XDR" readOnly value={preview.unsignedXdr} rows={3}/></details>
        <label><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} disabled={!!signed || busy} /> I reviewed the exact Testnet deployment and fees.</label>
        <button type="button" className="refresh-button" disabled={!reviewed || busy || !!signed || !adapter.capabilities.signTransaction} onClick={sign}>Sign deployment in {adapter.name}</button>
        {signed && <button type="button" className="refresh-button" disabled={busy} onClick={submit}>Submit reviewed Testnet deployment</button>}</div>}
      <label htmlFor="wallet-deployment-hash">Public deployment transaction hash</label>
      <input id="wallet-deployment-hash" value={hash} onChange={e => { setHash(e.target.value); setVerified(undefined); setBalance(""); }} disabled={busy} autoComplete="off" />
      <button type="button" className="refresh-button" disabled={busy || !hash.trim()} onClick={verify}>Check creation and XLM balance</button>
      {verified && <><p>Verified creation at ledger {verified.ledger}.</p><p>XLM SAC balance: <SensitiveAmount value={balance || "Unavailable"} /></p><p>Receiving requires the reviewed contract-payment flow (#98), not a classic G-address payment.</p><button className="refresh-button" type="button" onClick={() => void navigator.clipboard.writeText(record.address).catch(() => setMessage("Copy unavailable; select the public address manually."))}>Copy receiving address</button></>}
    </>}
    {busy && <button type="button" className="refresh-button" onClick={() => stop()}>Stop passkey wallet request</button>}
    {message && <p role="status">{message}</p>}
  </section>;
}
