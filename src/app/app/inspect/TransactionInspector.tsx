"use client";

import Link from "next/link";
import { useState } from "react";
import {
  inspectTransactionXdr,
  type InspectorNetwork,
  type TransactionInspection,
} from "@/lib/stellar/transaction-inspector";

export default function TransactionInspector() {
  const [xdr, setXdr] = useState("");
  const [network, setNetwork] = useState<InspectorNetwork>("testnet");
  const [inspection, setInspection] = useState<TransactionInspection | null>(null);
  const [error, setError] = useState("");
  function inspect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setInspection(null);
    const result = inspectTransactionXdr(xdr, network);
    if (!result.ok) { setError(result.message); return; }
    setError("");
    setInspection(result.value);
  }
  function change() { setInspection(null); setError(""); }
  return <main style={{ maxWidth: 850, padding: "32px 18px 80px", margin: "0 auto", overflowWrap: "anywhere" }}>
    <Link href="/app">← Back to Testnet workspace</Link>
    <h1>Inspect a Stellar transaction</h1>
    <p>Paste transaction envelope XDR to understand operations and identify some risks before signing it elsewhere.</p>
    <p><strong>Read-only:</strong> Feyo does not sign, submit, fetch information for, or save this XDR. This is not a security audit.</p>
    <form onSubmit={inspect} style={{ display: "grid", gap: 12 }}>
      <label htmlFor="inspect-network">Network passphrase used to compute the hash</label>
      <select id="inspect-network" value={network} onChange={event => { setNetwork(event.target.value as InspectorNetwork); change(); }}>
        <option value="testnet">Testnet</option><option value="mainnet">Mainnet (inspection only)</option>
      </select>
      <p>Unsigned XDR does not reveal its network. Your choice only changes the transaction hash. <strong>Feyo does not support Mainnet payments.</strong></p>
      <label htmlFor="inspect-xdr">Transaction XDR</label>
      <textarea id="inspect-xdr" data-testid="inspect-xdr" rows={7} value={xdr} onChange={event => { setXdr(event.target.value); change(); }} placeholder="Paste base64 transaction XDR" spellCheck={false} autoComplete="off" style={{ maxWidth: "100%", minWidth: 0, padding: 12 }} />
      <button type="submit" style={{ minHeight: 44 }}>Explain transaction</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {inspection && <section aria-label="Inspection result" data-testid="inspection-result">
      <h2>Transaction summary</h2>
      <dl>
        <dt>Network chosen for hash</dt><dd>{inspection.networkChoice}</dd>
        <dt>Transaction source</dt><dd>{inspection.source}</dd>
        <dt>Sequence</dt><dd>{inspection.sequence}</dd>
        <dt>Fee in stroops</dt><dd>{inspection.feeStroops}</dd>
        <dt>Transaction hash</dt><dd>{inspection.hash}</dd>
        <dt>Memo</dt><dd>{inspection.memo}</dd>
        <dt>Time bounds</dt><dd>{inspection.timeBounds}</dd>
        <dt>Inner signatures</dt><dd>{inspection.signatures}</dd>
      </dl>
      {inspection.feeBump && <section aria-label="Fee bump envelope">
        <h3>Fee-bump envelope</h3>
        <p>Outer fee payer: {inspection.feeBump.feeSource}</p>
        <p>Outer fee: {inspection.feeBump.outerFeeStroops} stroops; outer signatures: {inspection.feeBump.outerSignatures}</p>
        <p>The operations below belong to the inner transaction.</p>
      </section>}
      <h2>Risk notes</h2>
      {inspection.risks.length === 0
        ? <p>No predefined warnings found. <strong>This does not mean the transaction is safe.</strong></p>
        : <ul>{inspection.risks.map((risk, index) => <li key={index}><strong>{risk.level.toUpperCase()}</strong>{risk.operation ? " · Operation " + risk.operation : ""}: {risk.message}</li>)}</ul>}
      <h2>Operations ({inspection.operations.length})</h2>
      {inspection.operations.map(op => <article key={op.index} style={{ borderTop: "1px solid var(--line)", padding: "12px 0" }}>
        <h3>{op.index}. {op.type}</h3><p>{op.explanation}</p>
        <p>Source: {op.source}</p>
        <dl>{op.fields.map(field => <div key={field.name}><dt>{field.name}</dt><dd>{field.value}</dd></div>)}</dl>
      </article>)}
      <p><strong>Reminder:</strong> Do not sign anything you do not understand. Contract calls and unknown operation types require independent review.</p>
    </section>}
  </main>;
}
