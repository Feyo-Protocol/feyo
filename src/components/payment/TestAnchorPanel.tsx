"use client";
import { useEffect, useRef, useState } from "react";
import type { WalletAdapter } from "@/wallet/types";
import { readTestAnchorInfo, type AnchorAssetInfo } from "@/lib/anchors/sep24-info";

type Status = "idle" | "reading" | "signing" | "signed-in";
export function TestAnchorPanel({ adapter, account }: { adapter: WalletAdapter; account?: string }) {
  const [assets, setAssets] = useState<AnchorAssetInfo[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [notice, setNotice] = useState("");
  const token = useRef<string | null>(null);
  const sequence = useRef(0);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    const guard = sequence, request = pending, session = token;
    return () => { guard.current++; session.current = null; request.current?.abort(); };
  }, [account]);
  function cancel() {
    sequence.current++; pending.current?.abort(); token.current = null;
    setStatus("idle"); setNotice("Stopped waiting. Any late response will be ignored; no token is retained.");
  }
  async function perform(signIn: boolean) {
    if (signIn && !account) return;
    const version = ++sequence.current, controller = new AbortController();
    pending.current?.abort(); pending.current = controller;
    setStatus(signIn ? "signing" : "reading");
    setNotice(signIn ? "A server-provided SEP-10 manageData-only Testnet challenge will be verified before the wallet asks you to sign. Signing this challenge cannot transfer funds." : "Reading public information from testanchor.stellar.org…");
    if (signIn) {
      const result = await adapter.signTestAnchorChallenge(account!, {signal:controller.signal});
      if (sequence.current !== version || controller.signal.aborted) return;
      if (!result.ok) { setStatus("idle"); setNotice(result.message); return; }
      token.current = result.token; setStatus("signed-in");
      setNotice("Signed in to the Stellar Development Foundation test anchor. No deposit or withdrawal started.");
    } else {
      const result = await readTestAnchorInfo(fetch,controller.signal);
      if (sequence.current !== version || controller.signal.aborted) return;
      setStatus(token.current ? "signed-in" : "idle");
      if (result.ok) { setAssets(result.assets); setNotice("Public test-anchor information loaded. This does not start a transfer."); }
      else { setAssets([]); setNotice(result.message); }
    }
  }
  const busy = status === "signing" || status === "reading";
  return <section className="workspace-card anchor-panel" aria-label="Stellar test anchor">
    <h2>Stellar test anchor (SEP-10)</h2>
    <p>Test service: testanchor.stellar.org. Testnet only; no real assets or bank transfers. Public information is fetched only when you choose to load it.</p>
    {!account ? <p>Connect a Testnet wallet to sign in.</p> : <>
      <p>Connected public account: <code>{account}</code></p>
      <button type="button" className="refresh-button" disabled={busy} onClick={() => void perform(true)}>{status === "signing" ? "Waiting for signature…" : "Sign in to test anchor"}</button>
    </>}
    {busy && <button type="button" className="refresh-button" onClick={cancel}>Stop anchor request</button>}
    <p role="status">{notice}</p>
    <h3>Available deposit and withdrawal information (read-only)</h3>
    <button type="button" className="refresh-button" disabled={busy} onClick={() => void perform(false)}>Load test anchor information</button>
    {assets.length === 0 ? <p>Options unavailable or not advertised.</p> : <ul>{assets.map(asset => <li key={asset.asset}>
      <strong>{asset.asset}</strong> — Deposit {asset.depositEnabled ? "available" : "not enabled"}
      {asset.depositMin ? ` · minimum ${asset.depositMin}` : ""}{asset.depositMax ? ` · maximum ${asset.depositMax}` : ""}
      {asset.depositFee ? ` · fixed fee ${asset.depositFee}` : ""}{asset.depositFeePercent ? ` · percentage fee ${asset.depositFeePercent}%` : ""};
      Withdrawal {asset.withdrawalEnabled ? "available" : "not enabled"}
      {asset.withdrawalMin ? ` · minimum ${asset.withdrawalMin}` : ""}{asset.withdrawalMax ? ` · maximum ${asset.withdrawalMax}` : ""}
      {asset.withdrawalFee ? ` · fixed fee ${asset.withdrawalFee}` : ""}{asset.withdrawalFeePercent ? ` · percentage fee ${asset.withdrawalFeePercent}%` : ""}
    </li>)}</ul>}
    <p>Feyo only reads information and signs an authentication challenge. It does not start deposits or withdrawals.</p>
  </section>;
}
