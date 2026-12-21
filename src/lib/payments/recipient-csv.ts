import { contactLimit, lookalikes, validLabel, type Contact } from "./contacts";
import { csvText, parseCsvRecords } from "./csv";
import { isValidStellarDestinationAddress } from "../stellar/address";

/** CSV for saved recipients: a `label,address` header, then one recipient per row. */
export const RECIPIENT_CSV_MAX_BYTES = 100_000;
export const RECIPIENT_CSV_MAX_ROWS = 500;

/**
 * Spreadsheets run a cell that starts with one of these as a formula. Export puts an apostrophe in
 * front; import removes exactly one again. Labels that already look escaped get one more, so every
 * label comes back unchanged.
 */
const NEEDS_ESCAPE = /^'*[=+\-@|%＝＋－＠]/;
const IS_ESCAPED = /^'+[=+\-@|%＝＋－＠]/;
const escapeLabel = (label: string) => (NEEDS_ESCAPE.test(label) ? `'${label}` : label);
const unescapeLabel = (label: string) => (IS_ESCAPED.test(label) ? label.slice(1) : label);

/** Starts with a byte order mark, so spreadsheets read accented labels correctly. */
export function exportRecipientsCsv(contacts: readonly Contact[]): string {
  return "\ufeff" + csvText([["label", "address"], ...contacts.map((contact) => [escapeLabel(contact.label), contact.address])]);
}

export interface ImportRow {
  rowNumber: number;
  label: string;
  address: string;
  status: "new" | "existing" | "invalid";
  /** Why the row is invalid, or what is kept for an existing one. */
  reason?: string;
  /** Recipients whose address starts and ends like this one but is different. */
  lookalikes: Contact[];
}

export type ImportReview = { ok: true; rows: ImportRow[] } | { ok: false; rowNumber: number; message: string };

/** Reads a file for review. It never saves anything. */
export function reviewRecipientsCsv(csv: string, contacts: readonly Contact[]): ImportReview {
  if (new TextEncoder().encode(csv).byteLength > RECIPIENT_CSV_MAX_BYTES) return { ok: false, rowNumber: 1, message: "The file must be no larger than 100 KB." };
  const parsed = parseCsvRecords(csv);
  if (!parsed.ok) return { ok: false, ...parsed.issue };
  const [header, ...records] = parsed.records;
  const columns = header?.fields.map((value) => value.trim().toLowerCase()) ?? [];
  if (columns.length !== 2 || !columns.includes("label") || !columns.includes("address")) return { ok: false, rowNumber: header?.rowNumber ?? 1, message: "The first row must be exactly: label,address" };
  if (records.length === 0) return { ok: false, rowNumber: header.rowNumber, message: "The file has no recipients." };
  if (records.length > RECIPIENT_CSV_MAX_ROWS) return { ok: false, rowNumber: records[RECIPIENT_CSV_MAX_ROWS].rowNumber, message: `The file must have at most ${RECIPIENT_CSV_MAX_ROWS} rows.` };

  const saved = new Map(contacts.map((contact) => [contact.address, contact]));
  const seen = new Map<string, number>();
  const accepted: Contact[] = [...contacts];
  const rows = records.map(({ fields, rowNumber }): ImportRow => {
    const label = unescapeLabel((fields[columns.indexOf("label")] ?? "").trim());
    const address = (fields[columns.indexOf("address")] ?? "").trim();
    const invalid = (reason: string): ImportRow => ({ rowNumber, label, address, status: "invalid", reason, lookalikes: [] });
    if (fields.length !== 2) return invalid(`Expected 2 columns, found ${fields.length}.`);
    if (!isValidStellarDestinationAddress(address)) return invalid("The address is not a valid Stellar G… or M… address.");
    const firstRow = seen.get(address);
    if (firstRow !== undefined) return invalid(`Same address as row ${firstRow}.`);
    const existing = saved.get(address);
    if (existing) {
      seen.set(address, rowNumber);
      return { rowNumber, label, address, status: "existing", reason: existing.label === label ? "Already saved." : `Already saved as “${existing.label}”. That label is kept.`, lookalikes: [] };
    }
    if (!validLabel(label)) return invalid("The label must have 1–48 visible characters without hidden characters.");
    if (accepted.length >= contactLimit) return invalid(`Only ${contactLimit} recipients can be saved.`);
    seen.set(address, rowNumber);
    const similar = lookalikes(accepted, address);
    accepted.push({ label, address });
    return { rowNumber, label, address, status: "new", lookalikes: similar };
  });
  return { ok: true, rows };
}

/** The list to save after confirmation: saved recipients first and unchanged, then the new rows. */
export function mergeImport(contacts: readonly Contact[], rows: readonly ImportRow[]): Contact[] {
  return [...contacts, ...rows.filter((row) => row.status === "new").map(({ label, address }) => ({ label, address }))];
}
