"use client";
import { useEffect, useRef, useState } from "react";
import { fetchAccountStatement, statementCsv, stroopsToAmount, type StatementReport } from "../../lib/stellar/statement";
import { labelStorageKey, labelTotals, labeledStatementCsv, parseLabelStore } from "../../lib/payments/transaction-labels";

export function AccountStatement({ account }: { account: string }) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [report, setReport] = useState<StatementReport | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function generate(event: React.FormEvent) {
    event.preventDefault();
    const controller = new AbortController(); active.current?.abort(); active.current = controller;
    setBusy(true); setMessage(""); setReport(null);
    const result = await fetchAccountStatement(account, start, end, { signal: controller.signal });
    if (controller.signal.aborted) return;
    setBusy(false);
    if (result.ok) setReport(result.value); else setMessage(result.message);
  }
  function cancel() { active.current?.abort(); setBusy(false); setMessage("Statement request cancelled."); }
  function download(labeled = false) {
    if (!report) return;
    const csv = labeled
      ? labeledStatementCsv(report.statement, parseLabelStore(window.localStorage.getItem(labelStorageKey(account))))
      : statementCsv(report.statement);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = "feyo-testnet-statement-" + report.start + "-" + report.end + ".csv";
    anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="workspace-card" aria-label="Account statement" style={{overflowWrap:"anywhere"}}>
    <div className="card-heading"><div><p className="card-kicker">STATEMENT</p><h2>Account statement</h2></div></div>
    <p>A summary of Testnet ledger data, not a tax or audit document. Dates are UTC; end date is inclusive. Only the connected account is queried.</p>
    <form onSubmit={generate}>
      <label htmlFor="statement-start">Start date (UTC)</label><input id="statement-start" required type="date" value={start} onChange={e => { setStart(e.target.value); setReport(null); }} disabled={busy}/>
      <label htmlFor="statement-end">End date (UTC)</label><input id="statement-end" required type="date" value={end} onChange={e => { setEnd(e.target.value); setReport(null); }} disabled={busy}/>
      <button type="submit" className="refresh-button" disabled={busy}>Generate statement</button>
      {busy && <button type="button" className="refresh-button" onClick={cancel}>Cancel</button>}
    </form>
    {message && <p role="status">{message}</p>}
    {report && <section aria-label="Statement results">
      <p role="status">{report.statement.reconciled ? "Reconciled against observed ledger balance" : "Not reconciled — review differences and unknown effects"}</p>
      <p>Snapshot ledger {report.snapshotLedger}, closed at {report.snapshotAt}. Opening is reconstructed from account creation; historical closing is the observed snapshot minus later entries.</p>
      {report.statement.positions.map(p => <article key={p.asset.type === "pool" ? p.asset.poolId : p.asset.type === "issued" ? p.asset.code + p.asset.issuer : "XLM"}>
        <h3>{p.asset.code}</h3>{p.asset.type === "issued" && <p>Issuer: {p.asset.issuer}</p>}{p.asset.type === "pool" && <p>Pool: {p.asset.poolId}</p>}
        <dl><dt>Opening</dt><dd>{stroopsToAmount(p.openingStroops)}</dd><dt>Credits</dt><dd>{stroopsToAmount(p.creditsStroops)}</dd><dt>Debits (including fees)</dt><dd>{stroopsToAmount(p.debitsStroops)}</dd><dt>Closing from ledger snapshot</dt><dd>{stroopsToAmount(p.actualClosingStroops)}</dd><dt>Difference</dt><dd>{stroopsToAmount(p.differenceStroops)}</dd></dl>
      </article>)}
      {report.statement.unknownEffects.map((x, i) => <p key={i}>Not understood: {x.type} ({x.id}) — {x.reason}</p>)}
      <h3>Entries ({report.statement.entries.length})</h3>
      {report.statement.entries.slice(0, 50).map((x,i) => <p key={i}>{x.createdAt} · {x.operation} · {stroopsToAmount(x.deltaStroops)} {x.asset.code} {x.asset.type === "issued" ? x.asset.issuer : x.asset.type === "pool" ? x.asset.poolId : ""}</p>)}
      {report.statement.entries.length > 50 && <p>First 50 entries shown; CSV contains every entry.</p>}
      <h3>Totals by label</h3>
      <p>Labels and notes are stored in this browser only and are not on the ledger. Unlabeled movements appear as No label, so these totals match the statement above.</p>
      <table><thead><tr><th>Label</th><th>Asset</th><th>Money in</th><th>Money out</th><th>Movements</th></tr></thead>
      <tbody>{labelTotals(report.statement, parseLabelStore(window.localStorage.getItem(labelStorageKey(account)))).map((total, i) =>
        <tr key={i}><td>{total.label}</td><td>{total.asset.code}{total.asset.type === "issued" ? ` (${total.asset.issuer})` : total.asset.type === "pool" ? ` (${total.asset.poolId})` : ""}</td><td>{stroopsToAmount(total.moneyInStroops)}</td><td>{stroopsToAmount(total.moneyOutStroops)}</td><td>{total.count}</td></tr>)}</tbody></table>
      <button type="button" className="refresh-button" onClick={() => download()}>Download statement CSV</button>
      <button type="button" className="refresh-button" onClick={() => download(true)}>Download CSV with labels</button>
    </section>}
  </section>;
}
