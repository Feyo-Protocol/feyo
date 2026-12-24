"use client";

import { useState } from "react";
import { applyRestore, exportBackup, previewRestore, type RestorePlan } from "../../lib/backup";

export function BackupSettings() {
  const [password, setPassword] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<RestorePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function run(work: () => Promise<void>) {
    setBusy(true); setMessage("");
    try { await work(); } catch { setMessage("Backup operation refused. Check the password, file, or local storage. No restore is confirmed."); }
    finally { setBusy(false); }
  }
  return <section className="workspace-card" aria-labelledby="backup-title">
    <div className="card-heading"><div><p className="card-kicker">Saved in this browser</p><h2 id="backup-title">Encrypted backup</h2></div></div>
    <p>Export saved recipients, recipient groups and unresolved classic, shared-account, contract, path, batch and claim attempts. Session-only drafts are not saved. The password and file stay on your device. Signed XDR is a bearer authorization until expiry; keep the backup and password private. There is no password recovery.</p>
    <div className="draft-form">
      <label htmlFor="backup-password">Backup password</label>
      <input id="backup-password" type="password" autoComplete="new-password" value={password} disabled={busy} onChange={e => { setPassword(e.target.value); setPlan(null); }} />
      <button className="refresh-button" type="button" disabled={busy || password.length < 12} onClick={() => run(async () => {
        const contents = await exportBackup(localStorage, password);
        const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
        const link = document.createElement("a"); link.href = url; link.download = "feyo-testnet-backup.json"; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setPassword(""); setMessage("Encrypted backup downloaded.");
      })}>Export encrypted backup</button>
      <p>Choose at least 12 characters when exporting.</p>
      <label htmlFor="backup-file">Backup file</label>
      <input id="backup-file" type="file" accept=".json,application/json" disabled={busy} onChange={e => { setFile(e.target.files?.[0] ?? null); setPlan(null); }} />
      <button className="refresh-button" type="button" disabled={busy || !file || !password} onClick={() => run(async () => {
        setPlan(null);
        if (!file || file.size > 5_000_000) throw Error("Invalid file");
        setPlan(await previewRestore(await file.text(), password, localStorage));
        setPassword("");
      })}>Preview restore</button>
      {plan && <div>
        <p>{plan.skipped} invalid record(s) skipped. Existing unresolved attempts are kept, never overwritten. Conflicting attempts are blocked.</p>
        <ul>{plan.entries.map(entry => <li key={entry.key} style={{ overflowWrap: "anywhere" }}>{entry.key}: {entry.action}</li>)}</ul>
        <button className="refresh-button" type="button" disabled={busy} onClick={() => run(async () => {
          await applyRestore(plan, localStorage, navigator.locks);
          setPlan(null); window.location.reload();
        })}>Confirm restore and reload</button>
        <button className="refresh-button" type="button" disabled={busy} onClick={() => setPlan(null)}>Cancel restore</button>
      </div>}
      <p role="status">{message}</p>
    </div>
  </section>;
}
