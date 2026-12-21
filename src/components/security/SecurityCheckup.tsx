"use client";

import { useEffect, useState } from "react";
import { checkupAccount, type CheckupReport, type FindingLevel } from "@/lib/stellar/account-checkup";
import { STELLAR_TESTNET_HORIZON_URL } from "@/lib/stellar/network";

const order: Record<FindingLevel, number> = { critical: 0, warning: 1, info: 2 };

export function SecurityCheckup({ account }: { account?: string }) {
  const [report, setReport] = useState<CheckupReport | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!account) return;
    const controller = new AbortController();
    void fetch(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${account}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw Error(response.status === 404 ? "This account is not funded on Testnet yet." : `Horizon answered with HTTP ${response.status}.`);
        return checkupAccount(await response.json(), account);
      })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (!result.ok) { setNotice(result.error.message); return; }
        setReport(result.value);
      })
      .catch((error: unknown) => { if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "The account checkup could not be loaded."); })
    return () => controller.abort();
  }, [account]);

  const busy = !!account && !report && !notice;

  return <section className="workspace-card checkup-panel" aria-labelledby="checkup-title">
    <div className="card-heading"><div><p className="card-kicker">ACCOUNT REVIEW</p><h2 id="checkup-title">Security checkup</h2></div></div>
    {!account ? <p>Connect a Testnet account to run read-only checks.</p> : busy ? <p role="status">Checking the account record from Testnet Horizon…</p> : notice ? <p role="alert">{notice}</p> : report ? <>
      <p>Checks performed on this account record. This is information and advice; it does not establish account security.</p>
      <ul aria-label="Security checkup findings">{[...report.findings].sort((a, b) => order[a.level] - order[b.level]).map((finding) => <li key={finding.id} data-level={finding.level}>
        <strong>{finding.level.toUpperCase()}: {finding.title}</strong><p>{finding.detail}</p><p><b>What you can do:</b> {finding.action}</p>
      </li>)}</ul>
      {report.findings.length === 0 && <p>No findings were returned by the checks that ran.</p>}
      <p className="data-source-note">Checked: {report.checked.join(", ") || "none"}. Data skipped as malformed: {report.malformed.join(", ") || "none"}.</p>
    </> : null}
  </section>;
}
