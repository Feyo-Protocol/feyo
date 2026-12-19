"use client";
import { useEffect, useRef, useState } from "react";
import type { WalletAdapter } from "@/wallet/types";
import { readTestAnchorInfo, type AnchorAssetInfo } from "@/lib/anchors/sep24-info";

type Status = "idle" | "signing" | "signed-in";
export function TestAnchorPanel({ adapter, account }: { adapter: WalletAdapter; account?: string }) {
  const [assets, setAssets] = useState<AnchorAssetInfo[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [notice, setNotice] = useState("");
  // The token never leaves component memory; it is never logged or persisted.
  const token = useRef<string | null>(null);
  const sequence = useRef(0);

  useEffect(() => {
    let active = true;
    const guard = sequence;
    const controller = new AbortController();
    const version = ++sequence.current;
    token.current = null;
    void readTestAnchorInfo(fetch, controller.signal).then((outcome) => {
      if (!active || sequence.current !== version) return;
      if (outcome.ok) setAssets(outcome.assets);
      else setNotice(outcome.message);
    });
    return () => {
      active = false;
      guard.current++;
      token.current = null;
      controller.abort();
    };
  }, [account]);
  async function signIn() {
    if (!account) return;
    const version = ++sequence.current;
    setStatus("signing");
    setNotice("A server-provided SEP-10 manageData-only Testnet challenge will be verified before the wallet asks you to sign. Signing this challenge cannot transfer funds.");
    const result = await adapter.signTestAnchorChallenge(account);
    if (sequence.current !== version) return;
    if (!result.ok) { setStatus("idle"); setNotice(result.message); return; }
    token.current = result.token;
    setStatus("signed-in");
    setNotice("Signed in to the Stellar Development Foundation test anchor. No deposit or withdrawal started.");
  }
  return <section className="workspace-card anchor-panel" aria-label="Stellar test anchor">
    <h2>Stellar test anchor (SEP-10)</h2>
    <p>Test service: testanchor.stellar.org. Testnet only; no real assets or bank transfers.</p>
    {!account ? <p>Connect a Testnet wallet to sign in.</p> : <>
      <p>Connected public account: <code>{account}</code></p>
      <button type="button" className="refresh-button" disabled={status === "signing"} onClick={signIn}>
        {status === "signing" ? "Waiting for signature…" : "Sign in to test anchor"}
      </button>
    </>}
    <p role="status">{notice}</p>
    <h3>Available deposit and withdrawal information (read-only)</h3>
    {assets.length === 0 ? <p>Options unavailable or not advertised.</p> : <ul>
      {assets.map((asset) => <li key={asset.asset}>
        <strong>{asset.asset}</strong> — Deposit {asset.depositEnabled ? "available" : "not enabled"}
        {asset.depositMin ? ` · minimum ${asset.depositMin}` : ""}
        {asset.depositMax ? ` · maximum ${asset.depositMax}` : ""}
        {asset.depositFee ? ` · fixed fee ${asset.depositFee}` : ""};
        Withdrawal {asset.withdrawalEnabled ? "available" : "not enabled"}
        {asset.withdrawalMin ? ` · minimum ${asset.withdrawalMin}` : ""}
        {asset.withdrawalMax ? ` · maximum ${asset.withdrawalMax}` : ""}
        {asset.withdrawalFee ? ` · fixed fee ${asset.withdrawalFee}` : ""}
      </li>)}
    </ul>}
    <p>Feyo only reads information and signs an authentication challenge. It does not start deposits or withdrawals.</p>
  </section>;
}
