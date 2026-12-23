"use client";

import { useMemo, useState } from "react";
import { stroopsToAmount, type StatementReport } from "../../lib/stellar/statement";
import {
  buildBalanceSeries,
  buildStepChartGeometry,
  formatSignedStroops,
  statementAssetKey,
  statementAssetShortLabel,
} from "../../lib/stellar/statement-reports";

const MAX_TABLE_ROWS_COLLAPSED = 25;

export function StatementBalanceChart({ report }: { report: StatementReport }) {
  const assets = useMemo(
    () =>
      report.statement.positions.map((pos) => ({
        key: statementAssetKey(pos.asset),
        asset: pos.asset,
        label: statementAssetShortLabel(pos.asset),
      })),
    [report],
  );

  const [selectedAssetKey, setSelectedAssetKey] = useState<string>(() => assets[0]?.key ?? "");
  const effectiveAssetKey = assets.some((item) => item.key === selectedAssetKey)
    ? selectedAssetKey
    : (assets[0]?.key ?? "");

  const series = useMemo(
    () => (effectiveAssetKey ? buildBalanceSeries(report, effectiveAssetKey) : null),
    [report, effectiveAssetKey],
  );

  const geometry = useMemo(
    () => (series ? buildStepChartGeometry(series) : null),
    [series],
  );

  const [activeMarkerIdx, setActiveMarkerIdx] = useState<number>(0);
  const [showTable, setShowTable] = useState(false);
  const [showAllTableRows, setShowAllTableRows] = useState(false);

  if (!series || !geometry) {
    return (
      <section className="statement-chart-card" aria-label="Balance over time">
        <h3>Balance over time</h3>
        <p className="field-help">No asset positions were found in this statement period.</p>
      </section>
    );
  }

  const markerCount = geometry.markers.length;
  const safeMarkerIdx = Math.min(Math.max(activeMarkerIdx, 0), Math.max(0, markerCount - 1));
  const activeMarker = geometry.markers[safeMarkerIdx] ?? geometry.markers[markerCount - 1];
  const assetCode = series.asset.code;

  const summaryDescription =
    `Step chart of ${assetCode} balance from ${series.start} to ${series.end}. ` +
    `Opening balance ${stroopsToAmount(series.openingStroops)} ${assetCode}. ` +
    `Closing balance ${stroopsToAmount(series.actualClosingStroops)} ${assetCode}. ` +
    `Lowest ${stroopsToAmount(series.minStroops)} ${assetCode}, highest ${stroopsToAmount(series.maxStroops)} ${assetCode}, ` +
    `${series.entryCount} balance-changing entr${series.entryCount === 1 ? "y" : "ies"}. ` +
    (series.reconciled
      ? "Statement is reconciled."
      : `Warning: statement is not reconciled (difference ${formatSignedStroops(series.differenceStroops)} ${assetCode}, ${series.unknownEffectsCount} unknown effect(s)).`);

  function handleTimelineKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (markerCount === 0) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      setActiveMarkerIdx((prev) => Math.min(markerCount - 1, Math.min(prev, markerCount - 1) + 1));
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      setActiveMarkerIdx((prev) => Math.max(0, Math.min(prev, markerCount - 1) - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveMarkerIdx(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveMarkerIdx(markerCount - 1);
    }
  }

  const visibleTablePoints = showAllTableRows
    ? series.points
    : series.points.length <= MAX_TABLE_ROWS_COLLAPSED
      ? series.points
      : [
          ...series.points.slice(0, MAX_TABLE_ROWS_COLLAPSED - 1),
          series.points[series.points.length - 1],
        ];

  return (
    <section
      className="statement-chart-card"
      aria-labelledby="balance-chart-heading"
      data-testid="statement-balance-chart"
    >
      <div className="statement-chart-header">
        <div>
          <h3 id="balance-chart-heading">Balance over time ({assetCode})</h3>
          <p className="field-help">
            Step chart from {series.start} to {series.end} (UTC). Balances change in steps at each ledger entry.
          </p>
        </div>
        {assets.length > 1 && (
          <div className="statement-chart-picker">
            <label htmlFor="statement-chart-asset">Asset</label>
            <select
              id="statement-chart-asset"
              value={effectiveAssetKey}
              onChange={(event) => {
                setSelectedAssetKey(event.target.value);
                setActiveMarkerIdx(0);
                setShowAllTableRows(false);
              }}
            >
              {assets.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {series.asset.type === "issued" && (
        <p className="field-help">Issuer: <code>{series.asset.issuer}</code></p>
      )}
      {series.asset.type === "pool" && (
        <p className="field-help">Pool: <code>{series.asset.poolId}</code></p>
      )}

      {!series.reconciled && (
        <div
          className="statement-unreconciled-banner"
          role="alert"
          data-testid="chart-unreconciled-warning"
        >
          <strong>Statement not reconciled</strong>
          <p>
            Observed ledger closing ({stroopsToAmount(series.actualClosingStroops)} {assetCode}) differs from expected
            running balance ({stroopsToAmount(series.expectedClosingStroops)} {assetCode}) by{" "}
            <strong>{formatSignedStroops(series.differenceStroops)} {assetCode}</strong>
            {series.unknownEffectsCount > 0
              ? `, with ${series.unknownEffectsCount} unknown ledger effect${series.unknownEffectsCount === 1 ? "" : "s"}.`
              : "."}{" "}
            Do not treat this chart as a complete balance history.
          </p>
        </div>
      )}

      <dl className="statement-chart-stats">
        <div>
          <dt>Opening</dt>
          <dd data-testid="chart-opening-value">{stroopsToAmount(series.openingStroops)} {assetCode}</dd>
        </div>
        <div>
          <dt>Closing (ledger)</dt>
          <dd data-testid="chart-closing-value">{stroopsToAmount(series.actualClosingStroops)} {assetCode}</dd>
        </div>
        <div>
          <dt>Lowest</dt>
          <dd>{stroopsToAmount(series.minStroops)} {assetCode}</dd>
        </div>
        <div>
          <dt>Highest</dt>
          <dd>{stroopsToAmount(series.maxStroops)} {assetCode}</dd>
        </div>
      </dl>

      {series.entryCount === 0 && (
        <p className="field-help" data-testid="chart-empty-period-note">
          No balance-changing entries in this period. Balance remained at {stroopsToAmount(series.actualClosingStroops)} {assetCode}.
        </p>
      )}

      <div
        className="statement-svg-wrap"
        tabIndex={0}
        role="group"
        aria-label={`Interactive balance step chart for ${assetCode}. Use Left and Right arrow keys to inspect points.`}
        aria-describedby="balance-chart-sr-summary"
        onKeyDown={handleTimelineKeyDown}
        data-testid="statement-chart-focus-container"
      >
        <p id="balance-chart-sr-summary" className="sr-only">
          {summaryDescription}
        </p>
        <svg
          className="statement-svg"
          role="img"
          aria-labelledby="balance-chart-svg-title balance-chart-svg-desc"
          viewBox={`0 0 ${geometry.width} ${geometry.height}`}
          width={geometry.width}
          height={geometry.height}
          data-testid="statement-balance-svg"
        >
          <title id="balance-chart-svg-title">
            {assetCode} balance over time ({series.start} to {series.end})
          </title>
          <desc id="balance-chart-svg-desc">{summaryDescription}</desc>

          {/* Horizontal grid lines and Y-axis tick labels */}
          {geometry.yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={geometry.plotLeft}
                x2={geometry.plotRight}
                y1={tick.y}
                y2={tick.y}
                className="statement-svg-grid"
              />
              <text
                x={geometry.plotLeft - 8}
                y={tick.y + 4}
                textAnchor="end"
                className="statement-svg-label"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* X-axis baseline and date labels */}
          <line
            x1={geometry.plotLeft}
            x2={geometry.plotRight}
            y1={geometry.plotBottom}
            y2={geometry.plotBottom}
            className="statement-svg-axis"
          />
          <text x={geometry.plotLeft} y={geometry.height - 12} textAnchor="start" className="statement-svg-label">
            {geometry.startLabel}
          </text>
          {geometry.midLabel !== geometry.startLabel && geometry.midLabel !== geometry.endLabel && (
            <text
              x={(geometry.plotLeft + geometry.plotRight) / 2}
              y={geometry.height - 12}
              textAnchor="middle"
              className="statement-svg-label"
            >
              {geometry.midLabel}
            </text>
          )}
          <text x={geometry.plotRight} y={geometry.height - 12} textAnchor="end" className="statement-svg-label">
            {geometry.endLabel}
          </text>

          {/* Strictly orthogonal step path (M/H/V only) */}
          <path
            d={geometry.pathData}
            fill="none"
            className={series.reconciled ? "statement-svg-line" : "statement-svg-line unreconciled"}
            data-testid="statement-step-path"
          />

          {/* Visible dashed jump if observed closing differs from expected */}
          {geometry.discrepancyPathData && (
            <path
              d={geometry.discrepancyPathData}
              fill="none"
              className="statement-svg-discrepancy"
              data-testid="statement-discrepancy-path"
            />
          )}

          {/* Unreconciled watermark notice inside SVG so it is never hidden on the chart itself */}
          {!series.reconciled && (
            <text
              x={geometry.plotRight}
              y={geometry.plotTop + 12}
              textAnchor="end"
              className="statement-svg-warning-text"
            >
              Not reconciled
            </text>
          )}

          {/* Point markers (bounded when hundreds of entries) */}
          {geometry.markers.map((marker, idx) => {
            const isActive = idx === safeMarkerIdx;
            const isLast = idx === markerCount - 1;
            return (
              <circle
                key={marker.pointIndex}
                cx={marker.x}
                cy={marker.y}
                r={isActive ? 5.5 : isLast ? 4.5 : 3}
                className={
                  isActive
                    ? "statement-svg-point active"
                    : isLast && !series.reconciled
                      ? "statement-svg-point warning"
                      : "statement-svg-point"
                }
                onClick={() => setActiveMarkerIdx(idx)}
              />
            );
          })}
        </svg>
      </div>

      {/* Keyboard-accessible point inspector & controls */}
      {activeMarker && (
        <div className="statement-chart-inspector" aria-live="polite" data-testid="statement-point-readout">
          <div className="statement-inspector-controls">
            <button
              type="button"
              className="refresh-button"
              disabled={safeMarkerIdx <= 0}
              onClick={() => setActiveMarkerIdx(Math.max(0, safeMarkerIdx - 1))}
            >
              Previous point
            </button>
            <button
              type="button"
              className="refresh-button"
              disabled={safeMarkerIdx >= markerCount - 1}
              onClick={() => setActiveMarkerIdx(Math.min(markerCount - 1, safeMarkerIdx + 1))}
            >
              Next point
            </button>
            <button
              type="button"
              className="refresh-button"
              aria-expanded={showTable}
              onClick={() => setShowTable((prev) => !prev)}
            >
              {showTable ? "Hide data table" : "Show data table"}
            </button>
          </div>
          <p className="statement-inspector-text">
            <strong>
              Point {safeMarkerIdx + 1} of {markerCount}:
            </strong>{" "}
            <time dateTime={activeMarker.point.at}>{activeMarker.point.at}</time> ·{" "}
            <span>{activeMarker.point.operation.replaceAll("_", " ")}</span> · Balance{" "}
            <strong>{stroopsToAmount(activeMarker.point.balanceStroops)} {assetCode}</strong>
            {activeMarker.point.kind === "entry" && (
              <span> ({formatSignedStroops(activeMarker.point.deltaStroops)} {assetCode})</span>
            )}
          </p>
        </div>
      )}

      {/* Screen-reader-always-available and visually-toggleable accessible data table */}
      <div
        className={showTable ? "statement-table-scroll" : "sr-only"}
        tabIndex={showTable ? 0 : undefined}
        role={showTable ? "region" : undefined}
        aria-label={showTable ? `${assetCode} balance history table` : undefined}
        data-testid="statement-chart-table-wrap"
      >
        <table className="statement-data-table">
          <caption>
            {assetCode} balance history from {series.start} to {series.end} ({series.points.length} points)
          </caption>
          <thead>
            <tr>
              <th scope="col">Time (UTC)</th>
              <th scope="col">Event</th>
              <th scope="col">Change ({assetCode})</th>
              <th scope="col">Balance ({assetCode})</th>
            </tr>
          </thead>
          <tbody>
            {visibleTablePoints.map((pt) => (
              <tr key={`${pt.index}-${pt.at}`}>
                <td><time dateTime={pt.at}>{pt.at}</time></td>
                <td>{pt.operation.replaceAll("_", " ")}</td>
                <td>{pt.kind === "entry" ? formatSignedStroops(pt.deltaStroops) : "—"}</td>
                <td>{stroopsToAmount(pt.balanceStroops)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {showTable && series.points.length > MAX_TABLE_ROWS_COLLAPSED && !showAllTableRows && (
          <p className="field-help">
            Showing first {MAX_TABLE_ROWS_COLLAPSED - 1} entries plus the final closing balance ({series.points.length} total points).{" "}
            <button
              type="button"
              className="refresh-button"
              onClick={() => setShowAllTableRows(true)}
            >
              Show all {series.points.length} points
            </button>
          </p>
        )}
      </div>
    </section>
  );
}
