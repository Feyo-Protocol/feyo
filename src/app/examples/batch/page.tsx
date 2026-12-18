"use client";

import { useState } from "react";
import { createTestnetHorizonVerificationClient, verifyTestnetPaymentBatch } from "@/lib/stellar/payment-verification";
import { parsePaymentBatchCsv, type ParsedPaymentBatch } from "@/lib/payments/batch";

const HASH = "cd".repeat(32);
const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SAMPLE = "recipient,amount,asset\nGCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ,1.25,XLM\nGA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ,2,XLM";

export default function BatchExamplePage() {
  const [csv, setCsv] = useState("");
  const [result, setResult] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const parsed = csv ? parsePaymentBatchCsv(csv) : null;

  async function loadFile(file?: File) {
    if (!file) return;
    if (file.size > 1_000_000) { setMessage("Files must be no larger than 1 MB."); return; }
    setCsv(await file.text()); setResult([]); setMessage(`${file.name} loaded; inspect the rows below.`);
  }

  async function runFixture(batch: ParsedPaymentBatch) {
    const records = batch.rows.map((row, index) => ({
      id: String(8000 + index), transaction_hash: HASH, transaction_successful: true,
      source_account: SOURCE, type: "payment", from: SOURCE,
      to: row.destination, amount: row.amount,
      ...(row.asset.type === "native" ? { asset_type: "native" } : {
        asset_type: row.asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
        asset_code: row.asset.code, asset_issuer: row.asset.issuer,
      }),
    }));
    const client = createTestnetHorizonVerificationClient({ fetchImpl: async (url) => new Response(JSON.stringify(String(url).endsWith(`/transactions/${HASH}`)
      ? { hash: HASH, ledger: 456, successful: true, created_at: new Date().toISOString(), source_account: SOURCE, operation_count: records.length }
      : { _embedded: { records } }), { status: 200 }) });
    const verification = await verifyTestnetPaymentBatch({
      network: "testnet", transactionHash: HASH, source: SOURCE,
      rows: batch.rows.map((row) => ({ destination: row.destination, amountStroops: row.amountStroops, asset: row.asset })),
    }, { client });
    if (verification.status === "verified") {
      setResult(verification.evidence.map((entry, index) => `CSV row ${batch.rows[index].rowNumber}: operation ${entry.operationId} verified`));
      setMessage("Fixture verification succeeded row by row. These records are simulated, not on-ledger payments.");
    } else { setResult([]); setMessage(`Fixture verification: ${verification.status}.`); }
  }

  return <main className="workspace-shell"><section className="workspace-heading"><div><p className="workspace-eyebrow">Batch payout example · fixture mode</p><h1>Review a CSV batch</h1><p>This page demonstrates upload, row review and per-operation result rendering without a wallet, signing or a live network.</p></div></section>
    <section className="workspace-card"><label htmlFor="batch-fixture-file">Upload CSV</label><input id="batch-fixture-file" type="file" accept=".csv,text/csv" onChange={(event) => void loadFile(event.currentTarget.files?.[0])} /><label htmlFor="batch-fixture-csv">CSV contents</label><textarea id="batch-fixture-csv" rows={8} value={csv} onChange={(event) => { setCsv(event.target.value); setResult([]); }} placeholder={SAMPLE} />
      {parsed?.ok && <div className="table-scroll"><table><caption>Review every CSV row before the fixture result</caption><thead><tr><th>Row</th><th>Recipient</th><th>Amount</th><th>Asset</th><th>Duplicate</th></tr></thead><tbody>{parsed.batch.rows.map((row, index) => <tr key={index}><td>{row.rowNumber}</td><td><code>{row.destination}</code></td><td>{row.amount}</td><td>{row.asset.type === "native" ? "XLM" : `${row.asset.code} · ${row.asset.issuer}`}</td><td>{row.duplicateOf ? `Duplicate of row ${row.duplicateOf}` : "—"}</td></tr>)}</tbody></table><button className="wallet-button wallet-button-primary" type="button" onClick={() => void runFixture(parsed.batch)}>Run fixture ledger result</button></div>}
      {parsed && !parsed.ok && <ul role="alert">{parsed.issues.map((issue, index) => <li key={index}>Row {issue.rowNumber}: {issue.message}</li>)}</ul>}
      {message && <p role="status">{message}</p>}{result.length > 0 && <div><h2>Fixture result</h2><ul>{result.map((item) => <li key={item}>{item}</li>)}</ul></div>}
      <p>Fixture results are not payment evidence and cannot settle an order. The <a href="/app/batch">production batch payout workspace</a> requires a Testnet wallet and verifies the exact transaction.</p>
    </section></main>;
}
