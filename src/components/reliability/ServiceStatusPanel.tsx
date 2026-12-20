"use client";

import { useCallback, useEffect, useState } from "react";
import { compareWithHorizon, readHorizonStatus, readRpcStatus, singleFlight, type ServiceStatus } from "../../lib/stellar/network-status";
import { pollWhileVisible } from "../../lib/reliability/status-polling";

const readHorizon = singleFlight(() => readHorizonStatus());
const readRpc = singleFlight(() => readRpcStatus());

const STATE_TEXT: Record<ServiceStatus["state"], string> = { working: "Working", slow: "Slow or behind", unavailable: "Unavailable", unknown: "Unknown" };
const STATE_HELP: Record<ServiceStatus["state"], string> = {
  working: "The service answered with current data.",
  slow: "The service answers slowly or its data is behind. Results may be late.",
  unavailable: "The service could not be reached or reports a problem. If other websites load, the problem is probably not on your side.",
  unknown: "The answer could not be understood, so Feyo does not guess.",
};

export function ServiceStatusList({ services }: { services: readonly ServiceStatus[] }) {
  return <ul className="service-status-list">
    {services.map((item) => <li key={item.service} className="workspace-card" data-state={item.state} data-testid={`status-${item.service === "Horizon" ? "horizon" : "rpc"}`}>
      <h2>{item.service}</h2>
      <p><strong className="service-state">{STATE_TEXT[item.state]}</strong></p>
      <p>{STATE_HELP[item.state]}</p>
      <dl>
        <div><dt>Latest ledger</dt><dd>{item.latestLedger ?? "Unknown"}{item.ledgerAgeSeconds !== undefined && ` · closed ${item.ledgerAgeSeconds} seconds before this check`}</dd></div>
        {item.service === "Horizon" && <div><dt>Typical fee</dt><dd>{item.typicalFeeStroops ? `${item.typicalFeeStroops} stroops per operation` : "Unknown"}</dd></div>}
      </dl>
    </li>)}
  </ul>;
}

/** Information only. Nothing in the payment flow reads this, so it cannot allow or block a payment. */
export function ServiceStatusPanel() {
  const [services, setServices] = useState<ServiceStatus[] | null>(null);
  const [checkedAt, setCheckedAt] = useState("");
  const [busy, setBusy] = useState(false);

  const read = useCallback(async () => {
    const [horizon, rpc] = await Promise.all([readHorizon(), readRpc()]);
    setServices([horizon, compareWithHorizon(rpc, horizon)]);
    setCheckedAt(new Date().toLocaleTimeString());
  }, []);
  useEffect(() => pollWhileVisible(read, { page: document }), [read]);

  async function refresh() {
    setBusy(true);
    try { await read(); } finally { setBusy(false); }
  }

  return <>
    <p role="status">{services ? services.map((item) => item.label).join(". ") + "." : "Checking Horizon and Stellar RPC…"}</p>
    {services && <ServiceStatusList services={services} />}
    <div className="error-actions">
      <button type="button" className="refresh-button" disabled={busy || !services} onClick={() => void refresh()}>{busy ? "Checking…" : "Check now"}</button>
      {checkedAt && <span>Last checked at {checkedAt}. Refreshes every 30 seconds while this page is visible.</span>}
    </div>
  </>;
}
