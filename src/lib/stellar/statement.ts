/** Pure, exact-integer account-statement primitives. No live ledger claims are made here. */
export type StatementAsset = { type: "native"; code: "XLM" } | { type: "issued"; code: string; issuer: string };
export interface StatementEntry {
  id: string;
  createdAt: string;
  operation: string;
  asset: StatementAsset;
  /** Signed integer stroops; positive is credit, negative is debit. */
  deltaStroops: bigint;
  details: string;
}
export interface StatementUnknownEffect {
  id: string;
  type: string;
  reason: string;
}
export interface StatementPosition {
  asset: StatementAsset;
  openingStroops: bigint;
  debitsStroops: bigint;
  creditsStroops: bigint;
  expectedClosingStroops: bigint;
  actualClosingStroops: bigint;
  differenceStroops: bigint;
  reconciled: boolean;
}
export interface AccountStatement {
  positions: StatementPosition[];
  entries: StatementEntry[];
  unknownEffects: StatementUnknownEffect[];
  /** Unknown effects make complete reconciliation impossible, even if a numeric sum happens to match. */
  reconciled: boolean;
}
export const MAX_STELLAR_STROOPS = BigInt("9223372036854775807");
const AMOUNT = /^(?:0|[1-9][0-9]*)(?:\.([0-9]{1,7}))?$/;
function key(asset: StatementAsset): string {
  return asset.type === "native" ? "native:XLM" : "issued:" + asset.code + ":" + asset.issuer;
}
export function amountToStroops(text: string): bigint {
  const match = AMOUNT.exec(text);
  if (!match) throw new Error("Invalid Stellar decimal amount");
  const [whole, fractional = ""] = text.split(".");
  const value = BigInt(whole) * BigInt(10_000_000) + BigInt(fractional.padEnd(7, "0"));
  if (value > MAX_STELLAR_STROOPS) throw new Error("Amount exceeds Stellar signed 64-bit range");
  return value;
}
export function stroopsToAmount(value: bigint): string {
  const negative = value < BigInt(0);
  const positive = negative ? -value : value;
  return (negative ? "-" : "") + (positive / BigInt(10_000_000)) + "." +
    (positive % BigInt(10_000_000)).toString().padStart(7, "0");
}
export function reconcileStatement(
  entries: StatementEntry[],
  openingBalances: { asset: StatementAsset; stroops: bigint }[],
  closingBalances: { asset: StatementAsset; stroops: bigint }[],
  unknownEffects: StatementUnknownEffect[],
): AccountStatement {
  const opening = new Map(openingBalances.map(item => [key(item.asset), item]));
  const closing = new Map(closingBalances.map(item => [key(item.asset), item]));
  const assets = new Map<string, StatementAsset>();
  for (const item of [...openingBalances, ...closingBalances, ...entries]) assets.set(key(item.asset), item.asset);
  const positions = [...assets].sort(([a], [b]) => a.localeCompare(b)).map(([id, asset]) => {
    let creditsStroops = BigInt(0);
    let debitsStroops = BigInt(0);
    for (const entry of entries) {
      if (key(entry.asset) !== id) continue;
      if (entry.deltaStroops >= 0n) creditsStroops += entry.deltaStroops;
      else debitsStroops += -entry.deltaStroops;
    }
    const openingStroops = opening.get(id)?.stroops ?? 0n;
    const actualClosingStroops = closing.get(id)?.stroops ?? 0n;
    const expectedClosingStroops = openingStroops + creditsStroops - debitsStroops;
    const differenceStroops = actualClosingStroops - expectedClosingStroops;
    return {
      asset, openingStroops, creditsStroops, debitsStroops, expectedClosingStroops,
      actualClosingStroops, differenceStroops, reconciled: differenceStroops === 0n && opening.has(id) && closing.has(id),
    };
  });
  return {
    entries, positions, unknownEffects,
    reconciled: unknownEffects.length === 0 && positions.every(item => item.reconciled),
  };
}
/** Quote every CSV cell and neutralize spreadsheet formula prefixes, including leading whitespace. */
export function csvCell(value: string): string {
  const unsafe = /^[\s]*[=+@-]/.test(value) || /^[\t\r]/.test(value);
  const safe = unsafe ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function statementCsv(statement: AccountStatement): string {
  const rows = [["Date", "Effect ID", "Operation", "Asset", "Issuer", "Delta", "Details"]];
  for (const entry of statement.entries) rows.push([
    entry.createdAt, entry.id, entry.operation, entry.asset.code,
    entry.asset.type === "issued" ? entry.asset.issuer : "",
    stroopsToAmount(entry.deltaStroops), entry.details,
  ]);
  for (const unknown of statement.unknownEffects) rows.push([
    "", unknown.id, unknown.type, "", "", "", "NOT UNDERSTOOD: " + unknown.reason,
  ]);
  for (const position of statement.positions) rows.push([
    "", "", "RECONCILIATION", position.asset.code,
    position.asset.type === "issued" ? position.asset.issuer : "",
    stroopsToAmount(position.differenceStroops),
    "Difference = actual closing - (opening + credits - debits). " +
      (position.reconciled && statement.unknownEffects.length === 0 ? "Reconciled" : "NOT RECONCILED"),
  ]);
  return rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
