"use client";
import { useEffect, useRef, useState } from "react";
import { fetchAccountStatement, statementCsv, stroopsToAmount, type StatementReport } from "../../lib/stellar/statement";
import { labelStorageKey, labelTotals, labeledStatementCsv, parseLabelStore } from "../../lib/payments/transaction-labels";
import { assetKey, balanceSeries, compareStatements, periodDays, stepPath } from "../../lib/stellar/statement-chart";

export function AccountStatement({ account }: { account: string }) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [report, setReport] = useState<StatementReport | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [chartAsset, setChartAsset] = useState("");
  const [compareStart, setCompareStart] = useState("");
  const [compareEnd, setCompareEnd] = useState("");
  const [compareReport, setCompareReport] = useState<StatementReport | null>(null);
  const [compareMessage, setCompareMessage] = useState("");
  const [compareBusy, setCompareBusy] = useState(false);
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
  async function compare(event: React.FormEvent) {
    event.preventDefault();
    setCompareBusy(true); setCompareMessage(""); setCompareReport(null);
    const result = await fetchAccountStatement(account, compareStart, compareEnd);
    setCompareBusy(false);
    if (result.ok) setCompareReport(result.value); else setCompareMessage(result.message);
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
    <div className="card-heading"><div><p className="card-kicker">Statement</p><h2>Account statement</h2></div></div>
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

      <h3>Balance over time</h3>
      {(() => {
        const selected = report.statement.positions.find(p => assetKey(p.asset) === chartAsset) ?? report.statement.positions[0];
        if (!selected) return <p>No balances in this period, so there is nothing to chart.</p>;
        const points = balanceSeries(report.statement, selected.asset);
        const label = `${selected.asset.code} balance over time, ${points.length - 1} movement(s), opening ${stroopsToAmount(points[0].balanceStroops)}, closing ${stroopsToAmount(points[points.length - 1].balanceStroops)}`;
        return <>
          <label htmlFor="chart-asset">Chart asset</label>
          <select id="chart-asset" value={assetKey(selected.asset)} onChange={e => setChartAsset(e.target.value)}>
            {report.statement.positions.map(p => <option key={assetKey(p.asset)} value={assetKey(p.asset)}>{p.asset.code}{p.asset.type === "issued" ? ` (${p.asset.issuer})` : p.asset.type === "pool" ? ` (${p.asset.poolId})` : ""}</option>)}
          </select>
          {!report.statement.reconciled && <p role="alert">This statement does not reconcile, so this chart may not match the ledger balance. Review the differences above.</p>}
          {points.length === 1
            ? <p>No movements for {selected.asset.code} in this period. Balance stayed at {stroopsToAmount(points[0].balanceStroops)}.</p>
            : <div tabIndex={0} role="img" aria-label={label} style={{maxWidth:"100%",overflowX:"auto"}}>
                <svg viewBox="0 0 640 220" width="100%" height="auto" style={{minWidth:"280px",display:"block"}} aria-hidden="true">
                  <path d={stepPath(points)} fill="none" stroke="var(--accent)" strokeWidth="2.5" />
                </svg>
              </div>}
          <details>
            <summary>Balance chart as a table</summary>
            <div style={{maxHeight:"240px",overflowY:"auto"}}>
            <table><thead><tr><th scope="col">When (UTC)</th><th scope="col">Balance ({selected.asset.code})</th></tr></thead>
            <tbody>{points.map((point, i) => <tr key={i}><td>{point.at || "Opening"}</td><td>{stroopsToAmount(point.balanceStroops)}</td></tr>)}</tbody></table>
            </div>
          </details>
        </>;
      })()}
      <h3>Compare with another period</h3>
      <form onSubmit={compare}>
        <label htmlFor="compare-start">Second period start (UTC)</label><input id="compare-start" required type="date" value={compareStart} onChange={e => setCompareStart(e.target.value)} disabled={compareBusy}/>
        <label htmlFor="compare-end">Second period end (UTC)</label><input id="compare-end" required type="date" value={compareEnd} onChange={e => setCompareEnd(e.target.value)} disabled={compareBusy}/>
        <button type="submit" className="refresh-button" disabled={compareBusy}>Compare periods</button>
      </form>
      {compareMessage && <p role="status">{compareMessage}</p>}
      {compareReport && <>
        <p>First period {report.start} to {report.end} ({periodDays(report.start, report.end)} day(s)); second period {compareReport.start} to {compareReport.end} ({periodDays(compareReport.start, compareReport.end)} day(s)).
        {periodDays(report.start, report.end) !== periodDays(compareReport.start, compareReport.end) && <strong> These periods have different lengths, so totals are not directly comparable.</strong>}</p>
        {(!report.statement.reconciled || !compareReport.statement.reconciled) && <p role="alert">One of these statements does not reconcile, so this comparison may not match the ledger.</p>}
        <div style={{overflowX:"auto"}}>
        <table><thead><tr><th scope="col">Asset</th><th scope="col">Money in (first)</th><th scope="col">Money in (second)</th><th scope="col">Difference</th><th scope="col">Money out (first)</th><th scope="col">Money out (second)</th><th scope="col">Difference</th><th scope="col">Fees (first)</th><th scope="col">Fees (second)</th><th scope="col">Difference</th></tr></thead>
        <tbody>{compareStatements(report.statement, compareReport.statement).map(row =>
          <tr key={assetKey(row.asset)}><td>{row.asset.code}</td>
          <td>{stroopsToAmount(row.first.moneyInStroops)}</td><td>{stroopsToAmount(row.second.moneyInStroops)}</td><td>{stroopsToAmount(row.difference.moneyInStroops)}</td>
          <td>{stroopsToAmount(row.first.moneyOutStroops)}</td><td>{stroopsToAmount(row.second.moneyOutStroops)}</td><td>{stroopsToAmount(row.difference.moneyOutStroops)}</td>
          <td>{stroopsToAmount(row.first.feesStroops)}</td><td>{stroopsToAmount(row.second.feesStroops)}</td><td>{stroopsToAmount(row.difference.feesStroops)}</td></tr>)}</tbody></table>
        </div>
        <p>Fees are already included in money out. Amounts are exact; nothing is rounded.</p>
      </>}
    </section>}
  </section>;
}
