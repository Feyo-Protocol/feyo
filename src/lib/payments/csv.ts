/** CSV reading and writing shared by batch payments and saved recipients. It checks syntax only, never meaning. */

export interface CsvRecord { fields: string[]; rowNumber: number }

export interface CsvSyntaxIssue { rowNumber: number; message: string }

export function parseCsvRecords(input: string): { ok: true; records: CsvRecord[] } | { ok: false; issue: CsvSyntaxIssue } {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let afterQuote = false;
  let rowNumber = 1;
  let recordStart = 1;
  const finishField = () => { fields.push(field); field = ""; afterQuote = false; };
  const finishRecord = () => {
    finishField();
    if (!fields.every((value) => value.trim() === "")) records.push({ fields, rowNumber: recordStart });
    fields = [];
    rowNumber += 1;
    recordStart = rowNumber;
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { field += '"'; index += 1; }
        else { quoted = false; afterQuote = true; }
      } else {
        if (char === "\r" && text[index + 1] === "\n") { field += "\n"; index += 1; rowNumber += 1; }
        else { field += char; if (char === "\n" || char === "\r") rowNumber += 1; }
      }
      continue;
    }
    if (afterQuote && char !== "," && char !== "\r" && char !== "\n" && char.trim() !== "") {
      return { ok: false, issue: { rowNumber, message: "Unexpected characters after a closing quote." } };
    }
    if (char === '"') {
      if (field.trim() !== "" || afterQuote) return { ok: false, issue: { rowNumber, message: "A quote may only begin an empty CSV field." } };
      field = "";
      quoted = true;
    } else if (char === ",") finishField();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      finishRecord();
    } else if (!afterQuote) field += char;
  }
  if (quoted) return { ok: false, issue: { rowNumber: recordStart, message: "A quoted CSV field was not closed." } };
  if (fields.length > 0 || field.length > 0 || afterQuote) finishRecord();
  return { ok: true, records };
}

/** Always quoted, so a comma, quote or line break can never start another field or row. */
export function csvField(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export function csvText(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}
