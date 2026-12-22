"use client";

import { useMemo, useState } from "react";
import { addTemplate, deleteTemplate, fillFromTemplate, parseTemplates, renameTemplate, serializeTemplates, templateKey, type PaymentTemplate } from "@/lib/payments/templates";
import { parseContacts, contactKey } from "@/lib/payments/contacts";
import { advanceReminder, createReminder, dueReminders, parseReminders, reminderKey, removeReminder, serializeReminders, type PaymentReminder, type ReminderCadence } from "@/lib/payments/reminders";
import type { PaymentAsset } from "@/lib/payments/intent";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";

type Props = { recipient: string; amount: string; asset: PaymentAsset; held: { code: string; issuer: string }[]; onUse: (value: { recipient: string; amount: string; asset: PaymentTemplate["asset"] }) => void };

function today() { return new Date().toISOString().slice(0, 10); }
function save(key: string, value: string) { try { localStorage.setItem(key, value); return true; } catch { return false; } }
function read(key: string) { try { return localStorage.getItem(key); } catch { return null; } }

export function PaymentTemplatesPanel({ recipient, amount, asset, held, onUse }: Props) {
  const [templates, setTemplates] = useState<PaymentTemplate[]>(() => typeof window === "undefined" ? [] : parseTemplates(read(templateKey)));
  const [reminders, setReminders] = useState<PaymentReminder[]>(() => typeof window === "undefined" ? [] : parseReminders(read(reminderKey)));
  const [name, setName] = useState("");
  const [notice, setNotice] = useState("");
  const [reminderTemplate, setReminderTemplate] = useState("");
  const [cadence, setCadence] = useState<ReminderCadence>("monthly");
  const [date, setDate] = useState(today);

  const due = useMemo(() => dueReminders(reminders, today()), [reminders]);
  function writeTemplates(next: PaymentTemplate[]) { setTemplates(next); if (!save(templateKey, serializeTemplates(next))) setNotice("Browser storage is unavailable; the template was not saved."); }
  function writeReminders(next: PaymentReminder[]) { setReminders(next); if (!save(reminderKey, serializeReminders(next))) setNotice("Browser storage is unavailable; the reminder was not saved."); }
  function saveCurrent() {
    const result = addTemplate(templates, { name, recipient, amount, asset: asset.type === "native" ? { type: "native" } : asset });
    if (!result.ok) { setNotice(result.error.message); return; }
    writeTemplates(result.value); setName(""); setNotice("Template saved. It only fills the form; it never signs or sends.");
  }
  function applyTemplate(template: PaymentTemplate) {
    const contacts = parseContacts(read(contactKey));
    const result = fillFromTemplate(template, held, contacts);
    if (!result.ok) { setNotice(result.error.message); return; }
    onUse(result.value); setNotice(`Loaded ${template.name} into the form. Review every field before creating a draft.`);
  }
  function addReminder() {
    const result = createReminder(reminderTemplate, cadence, date);
    if (!result.ok) { setNotice(result.error.message); return; }
    if (reminders.some((item) => item.templateName === result.value.templateName)) { setNotice("This template already has a reminder."); return; }
    writeReminders([...reminders, result.value]); setNotice("Reminder saved. It will never send a payment automatically.");
  }
  function advance(id: string, message: string) { writeReminders(reminders.map((item) => item.id === id ? advanceReminder(item) : item)); setNotice(message); }

  return <section className="workspace-card templates-panel" aria-labelledby="templates-title">
    <div className="card-heading"><div><p className="card-kicker">LOCAL ONLY</p><h2 id="templates-title">Payment templates and reminders</h2></div></div>
    <p>Templates preserve the exact recipient, amount and issuer. A reminder is not proof of payment and never creates, signs or sends a transaction.</p>
    <div className="form-row"><div><label htmlFor="template-name">Save current form as template</label><input id="template-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Rent" /></div><button type="button" className="refresh-button" onClick={saveCurrent}>Save template</button></div>
    {templates.length === 0 ? <p>No templates saved in this browser.</p> : <ul>{templates.map((template) => <li key={template.name}><strong>{template.name}</strong> — <SensitiveAmount value={template.amount} unit={template.asset.type === "native" ? "XLM" : template.asset.code} /> to <code>{template.recipient}</code><div><button type="button" className="refresh-button" onClick={() => applyTemplate(template)}>Use</button><button type="button" className="refresh-button" onClick={() => { const next = prompt("New template name", template.name); if (next !== null) { const result = renameTemplate(templates, template.name, next); if (result.ok) writeTemplates(result.value); else setNotice(result.error.message); } }}>Rename</button><button type="button" className="refresh-button" onClick={() => writeTemplates(deleteTemplate(templates, template.name))}>Delete</button></div></li>)}</ul>}
    {templates.length > 0 && <div className="form-row"><div><label htmlFor="reminder-template">Add a reminder</label><select id="reminder-template" value={reminderTemplate} onChange={(event) => setReminderTemplate(event.target.value)}><option value="">Choose template</option>{templates.map((template) => <option key={template.name} value={template.name}>{template.name}</option>)}</select></div><div><label htmlFor="reminder-cadence">Repeat</label><select id="reminder-cadence" value={cadence} onChange={(event) => setCadence(event.target.value as ReminderCadence)}><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></div><div><label htmlFor="reminder-date">First due</label><input id="reminder-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></div><button type="button" className="refresh-button" onClick={addReminder}>Save reminder</button></div>}
    {due.length > 0 && <section aria-label="Due payment reminders"><h3>Due or late</h3><p>These are reminders only. They are not proof that a payment was made.</p><ul>{due.map((reminder) => { const template = templates.find((item) => item.name === reminder.templateName); return <li key={reminder.id}><strong>{reminder.templateName}</strong> — {reminder.nextDue < today() ? "late" : "due today"} ({reminder.nextDue}){template && <button type="button" className="refresh-button" onClick={() => applyTemplate(template)}>Open</button>}<button type="button" className="refresh-button" onClick={() => advance(reminder.id, "Reminder skipped; no payment was created.")}>Skip this time</button><button type="button" className="refresh-button" onClick={() => advance(reminder.id, "Occurrence marked done by hand; Feyo did not verify a payment.")}>Mark done by hand</button><button type="button" className="refresh-button" onClick={() => writeReminders(removeReminder(reminders, reminder.id))}>Remove</button></li>; })}</ul></section>}
    <p role="status">{notice}</p>
  </section>;
}
