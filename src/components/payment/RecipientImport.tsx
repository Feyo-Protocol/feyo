"use client";

import { useState } from "react";
import { contactKey, parseContacts } from "../../lib/payments/contacts";
import { exportRecipientsCsv, mergeImport, RECIPIENT_CSV_MAX_BYTES, reviewRecipientsCsv, type ImportRow } from "../../lib/payments/recipient-csv";
import { saveRecipients } from "../../lib/payments/recipient-groups";
import { announceRecipientChange, useContacts } from "./recipient-store";

const STATUS_TEXT = { new: "New", existing: "Existing", invalid: "Invalid" } as const;

export function RecipientImport() {
  const contacts = useContacts();
  // `before` is the stored text the review was made against; saving is refused if it changed since.
  const [review, setReview] = useState<{ rows: ImportRow[]; before: string | null } | null>(null);
  const [compared, setCompared] = useState(false);
  const [message, setMessage] = useState("");
  const [inputKey, setInputKey] = useState(0);

  function close(text: string) {
    setReview(null); setCompared(false); setMessage(text); setInputKey((key) => key + 1);
  }

  function download() {
    const url = URL.createObjectURL(new Blob([exportRecipientsCsv(contacts)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = "feyo-testnet-recipients.csv"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage("Recipients exported. The file is not encrypted.");
  }

  async function load(file?: File) {
    setReview(null); setCompared(false); setMessage("");
    if (!file) return;
    if (file.size > RECIPIENT_CSV_MAX_BYTES) { setMessage("The file must be no larger than 100 KB. Nothing was saved."); return; }
    try {
      const text = await file.text();
      const before = localStorage.getItem(contactKey);
      const result = reviewRecipientsCsv(text, parseContacts(before));
      if (!result.ok) { setMessage(`Row ${result.rowNumber}: ${result.message} Nothing was saved.`); return; }
      setReview({ rows: result.rows, before });
    } catch {
      setMessage("The file or browser storage could not be read. Nothing was saved.");
    }
  }

  function confirm() {
    if (!review) return;
    try {
      if (localStorage.getItem(contactKey) !== review.before) { close("Your saved recipients changed during the review. Nothing was saved. Choose the file again."); return; }
      saveRecipients(localStorage, mergeImport(parseContacts(review.before), review.rows));
      announceRecipientChange();
      close(`${count("new")} ${count("new") === 1 ? "recipient" : "recipients"} saved.`);
    } catch {
      setMessage("Browser storage is unavailable. Nothing was saved.");
    }
  }

  const count = (status: ImportRow["status"]) => review?.rows.filter((row) => row.status === status).length ?? 0;
  const similar = review?.rows.filter((row) => row.lookalikes.length > 0) ?? [];

  return <section className="workspace-card" aria-labelledby="recipient-csv-title">
    <h2 id="recipient-csv-title">CSV import and export</h2>
    <p>The file has a <code>label,address</code> header and one recipient per row. Labels are personal notes and do not verify identity. Groups are not part of this file; use the encrypted backup for those.</p>
    <button type="button" className="refresh-button" disabled={contacts.length === 0} onClick={download}>Export {contacts.length} saved {contacts.length === 1 ? "recipient" : "recipients"}</button>
    <h3>Import</h3>
    <label htmlFor="recipient-csv">Recipients CSV file</label>
    <input key={inputKey} id="recipient-csv" type="file" accept=".csv,text/csv" onChange={(event) => void load(event.currentTarget.files?.[0])} />
    {review && <div>
      <p role="status">{count("new")} new, {count("existing")} existing, {count("invalid")} invalid. Nothing is saved yet.</p>
      <div className="table-scroll" role="region" aria-label="Import review" tabIndex={0}><table>
        <caption>Review every address before saving</caption>
        <thead><tr><th>Row</th><th>Status</th><th>Label</th><th>Address</th><th>Reason</th></tr></thead>
        <tbody>{review.rows.map((row) => <tr key={row.rowNumber} data-status={row.status}>
          <td>{row.rowNumber}</td><td><strong>{STATUS_TEXT[row.status]}</strong></td><td><bdi>{row.label}</bdi></td><td><code>{row.address}</code></td><td>{row.reason ?? "—"}</td>
        </tr>)}</tbody>
      </table></div>
      {similar.length > 0 && <div className="recipient-warning" role="alert">
        <strong>Lookalike address. Compare the full addresses before saving.</strong>
        {similar.map((row) => <div key={row.rowNumber}>
          Row {row.rowNumber}<code>{row.address}</code>
          {row.lookalikes.map((contact) => <div key={contact.address}>looks like <bdi>{contact.label}</bdi><code>{contact.address}</code></div>)}
        </div>)}
        <label className="check-row"><input type="checkbox" checked={compared} onChange={(event) => setCompared(event.target.checked)} /> I compared the full addresses and want to save them.</label>
      </div>}
      <div className="group-actions">
        <button type="button" className="refresh-button" disabled={count("new") === 0 || (similar.length > 0 && !compared)} onClick={confirm}>Save {count("new")} new {count("new") === 1 ? "recipient" : "recipients"}</button>
        <button type="button" className="refresh-button" onClick={() => close("Import cancelled. Nothing was saved.")}>Cancel import</button>
      </div>
    </div>}
    <p role="status">{message}</p>
  </section>;
}
