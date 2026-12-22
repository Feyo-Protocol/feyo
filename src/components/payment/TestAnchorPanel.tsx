"use client";

import { useEffect, useRef, useState } from "react";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";
import type { WalletAdapter } from "@/wallet/types";
import { readTestAnchorInfo, type AnchorAssetInfo } from "@/lib/anchors/sep24-info";
import { TEST_ANCHOR_ORIGIN } from "@/lib/anchors/sep10";
import { describeDepositStatus, openAnchorWindow, pollDelayMs, readDepositLedgerEvidence, readDepositStatus, startInteractiveDeposit, type DepositStatusDescription } from "@/lib/anchors/sep24-deposit";

type Status = "idle" | "reading" | "signing" | "signed-in" | "starting" | "polling";

export function TestAnchorPanel({ adapter, account }: { adapter: WalletAdapter; account?: string }) {
  const [assets, setAssets] = useState<AnchorAssetInfo[]>([]);
  const [selectedAsset, setSelectedAsset] = useState("");
  const { hideBalances } = usePrivacySettings();
  const [amount, setAmount] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [signedIn, setSignedIn] = useState(false);
  const [notice, setNotice] = useState("");
  const [depositStatus, setDepositStatus] = useState<DepositStatusDescription | null>(null);
  const [ledgerMessage, setLedgerMessage] = useState("");
  const token = useRef<string | null>(null);
  const sequence = useRef(0);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    const guard = sequence, request = pending, session = token;
    return () => { guard.current++; session.current = null; request.current?.abort(); };
  }, [account]);

  function cancel() {
    sequence.current++; pending.current?.abort(); token.current = null;
    setStatus("idle"); setSignedIn(false); setDepositStatus(null); setLedgerMessage("Stopped. The sign-in token was cleared from memory.");
  }
  async function loadInfo() {
    const controller = new AbortController(); pending.current?.abort(); pending.current = controller; setStatus("reading");
    const result = await readTestAnchorInfo(fetch, controller.signal);
    if (controller.signal.aborted) return;
    if (result.ok) { setAssets(result.assets); setSelectedAsset(result.assets.find((asset) => asset.depositEnabled)?.asset ?? ""); setNotice("Test-anchor information loaded. This does not start a transfer."); }
    else { setAssets([]); setNotice(result.message); }
    setStatus(token.current ? "signed-in" : "idle");
  }
  async function signIn() {
    if (!account) return;
    const version = ++sequence.current, controller = new AbortController(); pending.current?.abort(); pending.current = controller; setStatus("signing");
    setNotice("A verified SEP-10 manageData-only Testnet challenge will be shown by the wallet. It cannot transfer funds.");
    const result = await adapter.signTestAnchorChallenge(account, { signal: controller.signal });
    if (sequence.current !== version || controller.signal.aborted) return;
    if (!result.ok) { setStatus("idle"); setNotice(result.message); return; }
    token.current = result.token; setSignedIn(true); setStatus("signed-in"); setNotice("Signed in to the Stellar Development Foundation test anchor. The token is kept in memory only.");
    if (!assets.length) void loadInfo();
  }
  async function startDeposit() {
    if (!account || !token.current || !selectedAsset || !amount) return;
    const version = ++sequence.current, controller = new AbortController(); pending.current?.abort(); pending.current = controller; setStatus("starting"); setDepositStatus(null); setLedgerMessage("");
    const started = await startInteractiveDeposit({ transferServer: TEST_ANCHOR_ORIGIN, token: token.current, account, assetCode: selectedAsset, fetchImpl: fetch, signal: controller.signal });
    if (sequence.current !== version || controller.signal.aborted) return;
    if (!started.ok) { setStatus("signed-in"); setNotice(started.message); return; }
    const opened = openAnchorWindow(started.url, window.open.bind(window));
    if (opened === "blocked") { setStatus("signed-in"); setNotice("The anchor window was blocked. Allow pop-ups and try again; the sign-in token remains in memory."); return; }
    setStatus("polling"); setNotice("Finish the test-anchor form using made-up details only. Feyo is checking the anchor status in the background.");
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const delay = pollDelayMs(attempt);
      if (delay === null) break;
      await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
      if (sequence.current !== version || controller.signal.aborted) return;
      const current = await readDepositStatus({ transferServer: TEST_ANCHOR_ORIGIN, token: token.current!, id: started.id, signal: controller.signal });
      if (!current.ok) { setStatus("signed-in"); setNotice(current.message); return; }
      const description = describeDepositStatus(current.status); setDepositStatus(description);
      if (current.status === "completed") {
        const hash = current.transactionLink?.split("/").pop() ?? null;
        const evidence = await readDepositLedgerEvidence({ hash, account, assetCode: selectedAsset, signal: controller.signal });
        setLedgerMessage(`Ledger shows: ${evidence.message}`);
        break;
      }
      if (description.final) break;
    }
    if (sequence.current === version) setStatus("signed-in");
  }

  const busy = status === "reading" || status === "signing" || status === "starting" || status === "polling";
  const depositAssets = assets.filter((asset) => asset.depositEnabled);
  return <section className="workspace-card anchor-panel" aria-label="Stellar test anchor">
    <h2>Stellar test anchor (SEP-24)</h2>
    <p>Test service: testanchor.stellar.org. Testnet only; no real assets or bank transfers. Use only made-up details on the anchor page.</p>
    {!account ? <p>Connect a Testnet wallet to sign in.</p> : <><p>Connected public account: <code>{account}</code></p><button type="button" className="refresh-button" disabled={busy} onClick={() => void signIn()}>{status === "signing" ? "Waiting for signature…" : signedIn ? "Signed in" : "Sign in to test anchor"}</button></>}
    <button type="button" className="refresh-button" disabled={busy} onClick={() => void loadInfo()}>Load test anchor information</button>
    {busy && <button type="button" className="refresh-button" onClick={cancel}>Stop anchor request</button>}
    <p role="status">{notice}</p>
    {depositAssets.length > 0 && <div className="anchor-deposit-form"><h3>Test deposit</h3><label htmlFor="anchor-deposit-asset">Asset</label><select id="anchor-deposit-asset" value={selectedAsset} onChange={(event) => setSelectedAsset(event.target.value)}>{depositAssets.map((asset) => <option key={asset.asset} value={asset.asset}>{asset.asset}</option>)}</select><label htmlFor="anchor-deposit-amount">Amount shown to the anchor</label><input id="anchor-deposit-amount" type={hideBalances ? "password" : "text"} value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" /><button type="button" className="refresh-button" disabled={!signedIn || !amount || busy} onClick={() => void startDeposit()}>{status === "starting" ? "Opening anchor…" : "Start test deposit"}</button><p>Opening is limited to the allowlisted testanchor.stellar.org origin. The sign-in token is never put in the URL, stored or logged.</p></div>}
    {assets.length === 0 ? <p>No deposit options loaded.</p> : <ul>{assets.map((asset) => <li key={asset.asset}><strong>{asset.asset}</strong> — Deposit {asset.depositEnabled ? "available" : "not enabled"}{asset.depositMin ? ` · minimum ${asset.depositMin}` : ""}{asset.depositMax ? ` · maximum ${asset.depositMax}` : ""}</li>)}</ul>}
    {depositStatus && <div aria-label="Deposit status"><h3>Anchor says: {depositStatus.message}</h3>{!depositStatus.known && <p>The unknown status is not treated as success.</p>}</div>}
    {ledgerMessage && <p role="status"><strong>{ledgerMessage}</strong></p>}
    <p>Feyo shows money as received only when an independent successful matching Testnet ledger operation is found.</p>
  </section>;
}
