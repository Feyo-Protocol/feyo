"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { requestFriendbotFunding } from "@/lib/stellar/friendbot";
import { shareOrCopy } from "../../lib/payments/share";
import type { StellarAssetBalance } from "@/lib/stellar/account-balances";
import { PaymentQr } from "./PaymentQr";

export function FundAccount({ account, refresh }: { account: string; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function fund() {
    if (controller.current) return;
    const current = new AbortController(); controller.current = current; setBusy(true);
    const result = await requestFriendbotFunding(account, { signal: current.signal });
    if (current.signal.aborted || controller.current !== current) return;
    controller.current = null; setBusy(false);
    setMessage(result.status === "funded" || result.status === "already_funded" ? "Funding requested. Checking the actual Testnet balance…" : result.message);
    if (result.status === "funded" || result.status === "already_funded") refresh();
  }
  return <div><button type="button" disabled={busy} onClick={() => void fund()}>{busy ? "Requesting test XLM…" : "Get free test XLM"}</button><p role="status">{message}</p></div>;
}

export type PaymentProgress = { signed: boolean; submitted: boolean; verified: boolean };
export function GettingStarted({ connected, funded, drafted, progress }: { connected: boolean; funded: boolean; drafted: boolean; progress: PaymentProgress }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => { try { if (localStorage.getItem("feyo.checklist.hidden") === "yes") requestAnimationFrame(() => setHidden(true)); } catch {} }, []);
  const steps = [["Connect a wallet", connected, "#wallet-title"], ["Fund the account", funded, "#balances"], ["Create a draft", drafted, "#draft"], ["Review and sign", progress.signed, "#draft"], ["Submit", progress.submitted, "#draft"], ["Verify", progress.verified, "#draft"]] as const;
  return <section className="workspace-card getting-started" aria-label="Getting started"><button type="button" className="getting-started-toggle" aria-expanded={!hidden} onClick={() => { const next = !hidden; setHidden(next); try { localStorage.setItem("feyo.checklist.hidden", next ? "yes" : "no"); } catch {} }}>{hidden ? "Show getting started" : "Hide getting started"}</button>{!hidden && <><h2>First Testnet payment</h2><p>Follow these steps for a classic payment. Only independently verified ledger evidence completes Verify. This checklist never fills, signs or sends anything.</p><ol className="getting-started-steps">{steps.map(([name, done, href]) => <li key={name} className={done ? "is-done" : undefined}><a href={href}>{name}</a><span className="sr-only"> — </span><span className="step-state">{done ? "Done" : "Not complete"}</span></li>)}</ol></>}</section>;
}

export function ReceiveAccount({ account, balances }: { account?: string; balances: StellarAssetBalance[] | null }) {
  const [message, setMessage] = useState("");
  if (!account) return <p role="status">Connect a Testnet wallet to show its receiving address.</p>;
  async function shareAddress() {
    if (!account) return;
    const result = await shareOrCopy({
      title: "Feyo Testnet receiving address",
      text: account,
      copyValue: account,
      copyLabel: "Receiving address",
    });
    setMessage(result.message);
  }
  return <section className="workspace-card" aria-label="Receive Testnet assets"><h2>Your receiving address</h2><p>The QR contains only this public address. The address itself does not identify a network. Use Stellar Testnet only; test assets have no monetary value.</p><p style={{ overflowWrap: "anywhere" }}><code aria-label="Full receiving address">{account.match(/.{1,4}/g)?.join(" ")}</code></p><div className="sent-request-actions"><button type="button" onClick={() => void shareAddress()}>Share</button><button type="button" onClick={() => { void navigator.clipboard.writeText(account).then(() => setMessage("Address copied without spaces."), () => setMessage("Copy failed. Select the full address manually.")); }}>Copy receiving address</button></div><p role="status">{message}</p><PaymentQr value={account} label="Public Testnet receiving address QR" /><h2>Assets this account can receive</h2><ul><li>XLM (native)</li>{balances?.filter(b => b.kind === "issued").map(b => b.kind === "issued" && <li key={b.code + b.issuer}>{b.code} · full issuer <code style={{ overflowWrap: "anywhere" }}>{b.issuer}</code></li>)}</ul><p>A trustline is required before receiving an issued asset; authorization and capacity can also limit receiving. Sending an asset without the required trustline fails. This list is an observation, not a guarantee.</p><Link href="/app/requests">Create a request for an exact amount</Link> · <Link href="/app">Payment workspace</Link></section>;
}
