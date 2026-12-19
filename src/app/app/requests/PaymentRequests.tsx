"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createTestnetPaymentRequest, parsePaymentRequestFragment, paymentRequestFragment } from "@/lib/payments/request";
import Workspace from "../Workspace";
import { PaymentQr } from "@/components/payment/PaymentQr";
import { PaymentQrScanner } from "@/components/payment/PaymentQrScanner";

export default function PaymentRequests() {
  const [fragment, setFragment] = useState<string | null>(null);
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [assetType, setAssetType] = useState<"native" | "issued">("native");
  const [assetCode, setAssetCode] = useState("");
  const [assetIssuer, setAssetIssuer] = useState("");
  const [link, setLink] = useState("");
  const [feedback, setFeedback] = useState("");
  const generation = useRef({ value: 0 });

  useEffect(() => {
    const token = generation.current;
    const update = () => { token.value++; setFragment(window.location.hash); setLink(""); setFeedback(""); };
    update();
    window.addEventListener("hashchange", update);
    return () => { token.value++; window.removeEventListener("hashchange", update); };
  }, []);

  function edit() { generation.current.value++; setLink(""); setFeedback(""); }

  function generate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = createTestnetPaymentRequest(destination, amount, assetType === "native" ? "XLM" : { code: assetCode.trim(), issuer: assetIssuer.trim() });
    if (!result.ok) { setLink(""); setFeedback(result.message); return; }
    generation.current.value++;
    setLink(`${window.location.origin}/app/requests${paymentRequestFragment(result.request)}`);
    setFeedback("Request link created. No payment has been made.");
  }

  async function copy() {
    const current = generation.current.value;
    try {
      await navigator.clipboard.writeText(link);
      if (generation.current.value === current) setFeedback("Request link copied.");
    } catch {
      if (generation.current.value === current) setFeedback("Could not copy. Select and copy the link below.");
    }
  }

  if (fragment === null) return <main className="workspace-shell"><p role="status">Loading payment request…</p></main>;
  if (fragment) {
    const agentProposed = new URLSearchParams(window.location.search).get("source") === "agent";
    const parsed = parsePaymentRequestFragment(fragment);
    if (parsed.ok) return <Workspace key={fragment} paymentRequest={parsed.request} agentProposed={agentProposed} />;
    return <main className="workspace-shell"><section className="workspace-card request-panel"><h1>Cannot open payment request</h1><p role="alert">{parsed.message}</p><Link href="/app/requests">Create a new request</Link><p><Link href="/app">Open workspace</Link></p></section></main>;
  }

  return <main className="workspace-shell">
    <header className="workspace-nav"><Link className="workspace-brand" href="/">feyo</Link><Link href="/app">Payment workspace</Link><span className="network-pill">Stellar Testnet</span></header>
    <section className="workspace-heading"><div><p className="workspace-eyebrow">Request a Testnet payment</p><h1>Share the payment details.</h1><p>Create an XLM or issued-asset request for a customer or another tester. They review the recipient and amount, then approve any payment in their own wallet.</p></div></section>
    <section className="workspace-card request-panel" aria-labelledby="request-title">
      <h2 id="request-title">Create a payment request</h2>
      <p>Test assets have no monetary value. The recipient address, asset and amount will be visible to anyone with this link.</p>
      <form className="draft-form" noValidate onSubmit={generate}>
        <label htmlFor="request-recipient">Recipient public address</label><input id="request-recipient" autoComplete="off" spellCheck={false} placeholder="G…" value={destination} onChange={(event) => { edit(); setDestination(event.target.value); }} />
        <fieldset className="request-asset-choice"><legend>Requested asset</legend>
          <label><input type="radio" name="request-asset" value="native" checked={assetType === "native"} onChange={() => { edit(); setAssetType("native"); }} /> XLM (native)</label>
          <label><input type="radio" name="request-asset" value="issued" checked={assetType === "issued"} onChange={() => { edit(); setAssetType("issued"); }} /> Issued asset</label>
        </fieldset>
        {assetType === "issued" && <>
          <label htmlFor="request-asset-code">Exact asset code</label><input id="request-asset-code" autoComplete="off" spellCheck={false} placeholder="USDC" maxLength={12} value={assetCode} onChange={(event) => { edit(); setAssetCode(event.target.value); }} />
          <label htmlFor="request-asset-issuer">Full asset issuer address</label><input id="request-asset-issuer" autoComplete="off" spellCheck={false} placeholder="G…" value={assetIssuer} onChange={(event) => { edit(); setAssetIssuer(event.target.value); }} />
          <p className="field-help">Codes are case-sensitive. The same code from another issuer is a different asset. Feyo does not check who the issuer is.</p>
        </>}
        <label htmlFor="request-amount">Exact amount in {assetType === "native" ? "XLM" : "the issued asset"}</label><input id="request-amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => { edit(); setAmount(event.target.value); }} />
        <p className="field-help">Stellar Testnet · {assetType === "native" ? "Native XLM" : "Exact code and issuer"} · Up to 7 decimal places</p>
        <button className="create-draft-button" type="submit">Create request link</button>
      </form>
      <p role="status">{feedback}</p>
      {link && <div className="draft-form"><label htmlFor="generated-request">Shareable request link</label><textarea id="generated-request" readOnly value={link} rows={4} /><button type="button" className="refresh-button" onClick={copy}>Copy request link</button><a href={link}>Open request for review</a><PaymentQr value={link} label="QR code for this Testnet payment request" /></div>}
      <PaymentQrScanner />
      <p>Requests are reusable and can be paid more than once. Feyo does not track invoices or authenticate the merchant. Confirm the recipient through a trusted channel. Opening a request never signs or sends funds.</p>
      <Link href="/docs/payment-requests">How payment requests work</Link>
    </section>
  </main>;
}
