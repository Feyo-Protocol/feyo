"use client";

import { useEffect, useRef, useState } from "react";
import { fetchAccountStatement, stroopsToAmount, type StatementReport } from "../../lib/stellar/statement";
import {
  compareStatementPeriods,
  formatSignedStroops,
  previousEqualPeriod,
  statementAssetShortLabel,
  type PeriodComparisonResult,
} from "../../lib/stellar/statement-reports";

export function StatementComparison({
  account,
  primaryReport,
}: {
  account: string;
  primaryReport: StatementReport | null;
}) {
  const [periodAStart, setPeriodAStart] = useState("");
  const [periodAEnd, setPeriodAEnd] = useState("");
  const [periodBStart, setPeriodBStart] = useState("");
  const [periodBEnd, setPeriodBEnd] = useState("");
  const [comparison, setComparison] = useState<PeriodComparisonResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef<AbortController | null>(null);
  const userEdited = useRef(false);

  useEffect(() => () => active.current?.abort(), []);

  // Pre-fill Period B with the loaded statement and Period A with the immediately preceding equal period.
  useEffect(() => {
    if (!primaryReport || userEdited.current) return;
    const prev = previousEqualPeriod(primaryReport.start, primaryReport.end);
    queueMicrotask(() => {
      setPeriodBStart(primaryReport.start);
      setPeriodBEnd(primaryReport.end);
      if (prev) {
        setPeriodAStart(prev.start);
        setPeriodAEnd(prev.end);
      }
    });
  }, [primaryReport]);

  async function runComparison(event: React.FormEvent) {
    event.preventDefault();
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    setBusy(true);
    setMessage("");
    setComparison(null);

    const reuseA =
      primaryReport &&
      primaryReport.start === periodAStart &&
      primaryReport.end === periodAEnd;
    const reuseB =
      primaryReport &&
      primaryReport.start === periodBStart &&
      primaryReport.end === periodBEnd;

    const [resA, resB] = await Promise.all([
      reuseA
        ? Promise.resolve({ ok: true as const, value: primaryReport })
        : fetchAccountStatement(account, periodAStart, periodAEnd, { signal: controller.signal }),
      reuseB
        ? Promise.resolve({ ok: true as const, value: primaryReport })
        : fetchAccountStatement(account, periodBStart, periodBEnd, { signal: controller.signal }),
    ]);

    if (controller.signal.aborted) return;
    setBusy(false);

    if (!resA.ok) {
      setMessage(`Period A error: ${resA.message}`);
      return;
    }
    if (!resB.ok) {
      setMessage(`Period B error: ${resB.message}`);
      return;
    }

    try {
      setComparison(compareStatementPeriods(resA.value, resB.value));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not compare periods.");
    }
  }

  function cancel() {
    active.current?.abort();
    setBusy(false);
    setMessage("Period comparison cancelled.");
  }

  return (
    <section
      className="statement-compare-card"
      aria-labelledby="statement-compare-heading"
      data-testid="statement-period-comparison"
    >
      <h3 id="statement-compare-heading">Compare two periods</h3>
      <p className="field-help">
        Choose two UTC date ranges to compare exact money in, money out (excluding fees), and network fees side by side.
      </p>

      <form className="statement-compare-form" onSubmit={runComparison}>
        <fieldset className="statement-period-group">
          <legend>Period A (earlier / baseline)</legend>
          <div className="statement-date-pair">
            <div>
              <label htmlFor="compare-a-start">Period A start (UTC)</label>
              <input
                id="compare-a-start"
                type="date"
                required
                value={periodAStart}
                disabled={busy}
                onChange={(e) => {
                  userEdited.current = true;
                  setPeriodAStart(e.target.value);
                  setComparison(null);
                }}
              />
            </div>
            <div>
              <label htmlFor="compare-a-end">Period A end (UTC)</label>
              <input
                id="compare-a-end"
                type="date"
                required
                value={periodAEnd}
                disabled={busy}
                onChange={(e) => {
                  userEdited.current = true;
                  setPeriodAEnd(e.target.value);
                  setComparison(null);
                }}
              />
            </div>
          </div>
        </fieldset>

        <fieldset className="statement-period-group">
          <legend>Period B (comparison)</legend>
          <div className="statement-date-pair">
            <div>
              <label htmlFor="compare-b-start">Period B start (UTC)</label>
              <input
                id="compare-b-start"
                type="date"
                required
                value={periodBStart}
                disabled={busy}
                onChange={(e) => {
                  userEdited.current = true;
                  setPeriodBStart(e.target.value);
                  setComparison(null);
                }}
              />
            </div>
            <div>
              <label htmlFor="compare-b-end">Period B end (UTC)</label>
              <input
                id="compare-b-end"
                type="date"
                required
                value={periodBEnd}
                disabled={busy}
                onChange={(e) => {
                  userEdited.current = true;
                  setPeriodBEnd(e.target.value);
                  setComparison(null);
                }}
              />
            </div>
          </div>
        </fieldset>

        <div className="statement-compare-actions">
          <button type="submit" className="refresh-button" disabled={busy}>
            {busy ? "Comparing…" : "Compare periods"}
          </button>
          {busy && (
            <button type="button" className="refresh-button" onClick={cancel}>
              Cancel comparison
            </button>
          )}
        </div>
      </form>

      {message && <p role="status" className="field-error">{message}</p>}

      {comparison && (
        <div className="statement-compare-results" data-testid="comparison-results">
          <p className="field-help" data-testid="comparison-period-summary">
            Period A: <strong>{comparison.periodA.start}</strong> to <strong>{comparison.periodA.end}</strong> (
            {comparison.periodA.days} day{comparison.periodA.days === 1 ? "" : "s"}) · Period B:{" "}
            <strong>{comparison.periodB.start}</strong> to <strong>{comparison.periodB.end}</strong> (
            {comparison.periodB.days} day{comparison.periodB.days === 1 ? "" : "s"}). Difference is Period B minus Period A.
          </p>

          {comparison.differentLengths && comparison.lengthWarning && (
            <div
              className="statement-length-warning"
              role="status"
              data-testid="period-length-warning"
            >
              <strong>Different period lengths</strong>
              <p>{comparison.lengthWarning}</p>
            </div>
          )}

          {(!comparison.periodA.reconciled || !comparison.periodB.reconciled) && (
            <div
              className="statement-unreconciled-banner"
              role="alert"
              data-testid="comparison-unreconciled-warning"
            >
              <strong>Reconciliation warning</strong>
              <p>
                {!comparison.periodA.reconciled && !comparison.periodB.reconciled
                  ? "Neither Period A nor Period B reconciled against the observed ledger snapshot."
                  : !comparison.periodA.reconciled
                    ? "Period A did not reconcile against the observed ledger snapshot."
                    : "Period B did not reconcile against the observed ledger snapshot."}{" "}
                Review unknown effects and differences before relying on these totals.
              </p>
            </div>
          )}

          {comparison.rows.length === 0 ? (
            <p className="field-help">No asset balances or entries found in either period.</p>
          ) : (
            comparison.rows.map((row) => (
              <article
                key={row.assetKey}
                className="statement-compare-asset"
                data-testid={`comparison-asset-${row.asset.code}`}
              >
                <h4>{statementAssetShortLabel(row.asset)}</h4>
                {row.asset.type === "issued" && (
                  <p className="field-help">Issuer: <code>{row.asset.issuer}</code></p>
                )}
                {row.asset.type === "pool" && (
                  <p className="field-help">Pool: <code>{row.asset.poolId}</code></p>
                )}
                <div
                  className="statement-table-scroll"
                  tabIndex={0}
                  role="region"
                  aria-label={`${row.asset.code} period comparison table`}
                >
                  <table className="statement-data-table">
                    <caption>
                      {row.asset.code} comparison: Period A ({comparison.periodA.days}d) vs Period B ({comparison.periodB.days}d)
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Metric</th>
                        <th scope="col">
                          Period A ({comparison.periodA.days}d)
                        </th>
                        <th scope="col">
                          Period B ({comparison.periodB.days}d)
                        </th>
                        <th scope="col">Difference (B − A)</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <th scope="row">Money in</th>
                        <td>{stroopsToAmount(row.periodA.moneyInStroops)}</td>
                        <td>{stroopsToAmount(row.periodB.moneyInStroops)}</td>
                        <td>{formatSignedStroops(row.moneyInDiffStroops)}</td>
                      </tr>
                      <tr>
                        <th scope="row">Money out (excl. fees)</th>
                        <td>{stroopsToAmount(row.periodA.moneyOutStroops)}</td>
                        <td>{stroopsToAmount(row.periodB.moneyOutStroops)}</td>
                        <td>{formatSignedStroops(row.moneyOutDiffStroops)}</td>
                      </tr>
                      <tr>
                        <th scope="row">Network fees</th>
                        <td>{stroopsToAmount(row.periodA.feesStroops)}</td>
                        <td>{stroopsToAmount(row.periodB.feesStroops)}</td>
                        <td>{formatSignedStroops(row.feesDiffStroops)}</td>
                      </tr>
                      <tr>
                        <th scope="row">Net change</th>
                        <td>{stroopsToAmount(row.periodA.netChangeStroops)}</td>
                        <td>{stroopsToAmount(row.periodB.netChangeStroops)}</td>
                        <td>{formatSignedStroops(row.netChangeDiffStroops)}</td>
                      </tr>
                      <tr>
                        <th scope="row">Entries</th>
                        <td>{row.periodA.entryCount}</td>
                        <td>{row.periodB.entryCount}</td>
                        <td>{row.entryCountDiff > 0 ? `+${row.entryCountDiff}` : String(row.entryCountDiff)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </article>
            ))
          )}
        </div>
      )}
    </section>
  );
}
