import { csvCell, stroopsToAmount, type AccountStatement, type StatementAsset, type StatementEntry } from "../stellar/statement";

/**
 * Private, browser-local labels and notes for account movements.
 *
 * A movement is keyed by its Horizon operation id (the TOID shared by the
 * activity list and the statement effects), so one transaction holding
 * several payments keeps a separate label per operation. Network-fee
 * entries have no operation, so they are keyed by transaction hash.
 * Nothing here is written to the ledger or sent anywhere.
 */
export interface TransactionLabel { id: string; name: string }
export interface LabelAssignment { labelId: string | null; note: string }
export interface LabelStore {
  version: 1;
  labels: TransactionLabel[];
  assignments: Record<string, LabelAssignment>;
}
export const NO_LABEL = "No label";
export const labelLimit = 100;
export const assignmentLimit = 5000;

export function labelStorageKey(account: string): string {
  return `feyo.testnet.transaction-labels.v1.${account}`;
}
export function operationKey(operationId: string): string {
  return `op:${operationId}`;
}
export function feeKey(transactionHash: string): string {
  return `fee:${transactionHash}`;
}
/** The label key for one statement entry, or null when it cannot be keyed. */
export function statementEntryKey(entry: StatementEntry): string | null {
  if (entry.operationId) return operationKey(entry.operationId);
  if (entry.operation === "network_fee" && /^[0-9a-f]{64}$/.test(entry.id)) return feeKey(entry.id);
  return null;
}

const validName = (value: unknown): value is string =>
  typeof value === "string" && value.length >= 1 && value.length <= 48 &&
  value.trim() === value && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value);
const validNote = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 280 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value.replaceAll("\n", ""));
const validKey = (value: string) => /^(?:op:[0-9]{1,20}|fee:[0-9a-f]{64})$/.test(value);

export function validLabelStore(value: unknown): value is LabelStore {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const store = value as LabelStore;
  if (store.version !== 1 || !Array.isArray(store.labels) || store.labels.length > labelLimit) return false;
  if (!store.assignments || typeof store.assignments !== "object" || Array.isArray(store.assignments)) return false;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const label of store.labels) {
    if (!label || Object.keys(label).length !== 2 || typeof label.id !== "string" ||
        !/^[A-Za-z0-9-]{1,64}$/.test(label.id) || !validName(label.name) ||
        ids.has(label.id) || names.has(label.name.toLowerCase())) return false;
    ids.add(label.id);
    names.add(label.name.toLowerCase());
  }
  const entries = Object.entries(store.assignments);
  if (entries.length > assignmentLimit) return false;
  for (const [key, assignment] of entries) {
    if (!validKey(key) || !assignment || Object.keys(assignment).length !== 2 ||
        !(assignment.labelId === null || ids.has(assignment.labelId)) ||
        !validNote(assignment.note)) return false;
  }
  return true;
}

export function emptyLabelStore(): LabelStore {
  return { version: 1, labels: [], assignments: {} };
}
export function parseLabelStore(raw: string | null): LabelStore {
  if (!raw || raw.length > 2_000_000) return emptyLabelStore();
  try {
    const data: unknown = JSON.parse(raw);
    return validLabelStore(data) ? data : emptyLabelStore();
  } catch { return emptyLabelStore(); }
}
export function serializeLabelStore(store: LabelStore): string {
  if (!validLabelStore(store)) throw Error("Invalid label data");
  return JSON.stringify(store);
}

function nextId(store: LabelStore): string {
  let n = store.labels.length + 1;
  while (store.labels.some((label) => label.id === `label-${n}`)) n += 1;
  return `label-${n}`;
}
/** Returns a new store, or null when the name is invalid or already used. */
export function addLabel(store: LabelStore, name: string): LabelStore | null {
  const trimmed = name.trim();
  if (!validName(trimmed) || store.labels.length >= labelLimit ||
      store.labels.some((label) => label.name.toLowerCase() === trimmed.toLowerCase())) return null;
  return { ...store, labels: [...store.labels, { id: nextId(store), name: trimmed }] };
}
export function renameLabel(store: LabelStore, id: string, name: string): LabelStore | null {
  const trimmed = name.trim();
  if (!validName(trimmed) || !store.labels.some((label) => label.id === id) ||
      store.labels.some((label) => label.id !== id && label.name.toLowerCase() === trimmed.toLowerCase())) return null;
  return { ...store, labels: store.labels.map((label) => label.id === id ? { ...label, name: trimmed } : label) };
}
/** Deleting a label keeps its notes; its movements fall back to "No label". */
export function deleteLabel(store: LabelStore, id: string): LabelStore {
  const assignments: Record<string, LabelAssignment> = {};
  for (const [key, assignment] of Object.entries(store.assignments)) {
    assignments[key] = assignment.labelId === id ? { ...assignment, labelId: null } : assignment;
  }
  return { version: 1, labels: store.labels.filter((label) => label.id !== id), assignments };
}
export function assignLabel(store: LabelStore, key: string, labelId: string | null, note: string): LabelStore | null {
  if (!validKey(key) || !validNote(note)) return null;
  if (labelId !== null && !store.labels.some((label) => label.id === labelId)) return null;
  const assignments = { ...store.assignments };
  if (labelId === null && note === "") delete assignments[key];
  else {
    if (!(key in assignments) && Object.keys(assignments).length >= assignmentLimit) return null;
    assignments[key] = { labelId, note };
  }
  return { ...store, assignments };
}
export function labelName(store: LabelStore, key: string | null): string {
  const id = key ? store.assignments[key]?.labelId : null;
  return store.labels.find((label) => label.id === id)?.name ?? NO_LABEL;
}

export interface LabelTotal {
  label: string;
  asset: StatementAsset;
  moneyInStroops: bigint;
  moneyOutStroops: bigint;
  count: number;
}
function assetKey(asset: StatementAsset): string {
  return asset.type === "native" ? "native:XLM" : asset.type === "pool" ? `pool:${asset.poolId}` : `issued:${asset.code}:${asset.issuer}`;
}
/**
 * Money in and out per label and asset for the statement period.
 * Every entry lands in exactly one bucket, so the per-asset sums of these
 * totals equal the statement position credits and debits.
 */
export function labelTotals(statement: AccountStatement, store: LabelStore): LabelTotal[] {
  const totals = new Map<string, LabelTotal>();
  for (const entry of statement.entries) {
    const label = labelName(store, statementEntryKey(entry));
    const id = `${label}\n${assetKey(entry.asset)}`;
    const total = totals.get(id) ?? { label, asset: entry.asset, moneyInStroops: BigInt(0), moneyOutStroops: BigInt(0), count: 0 };
    if (entry.deltaStroops >= BigInt(0)) total.moneyInStroops += entry.deltaStroops;
    else total.moneyOutStroops += -entry.deltaStroops;
    total.count += 1;
    totals.set(id, total);
  }
  return [...totals.values()].sort((a, b) =>
    (a.label === NO_LABEL ? 1 : 0) - (b.label === NO_LABEL ? 1 : 0) ||
    a.label.localeCompare(b.label) || assetKey(a.asset).localeCompare(assetKey(b.asset)));
}

/** Statement CSV with the private label and note columns added, formula-safe. */
export function labeledStatementCsv(statement: AccountStatement, store: LabelStore): string {
  const rows = [["Date", "Effect ID", "Operation", "Asset", "Issuer or pool ID", "Delta", "Label", "Private note", "Details"]];
  for (const entry of statement.entries) {
    const key = statementEntryKey(entry);
    rows.push([
      entry.createdAt, entry.id, entry.operation, entry.asset.code,
      entry.asset.type === "issued" ? entry.asset.issuer : entry.asset.type === "pool" ? entry.asset.poolId : "",
      stroopsToAmount(entry.deltaStroops), labelName(store, key),
      key ? store.assignments[key]?.note ?? "" : "", entry.details,
    ]);
  }
  for (const total of labelTotals(statement, store)) {
    rows.push(["", "", "LABEL TOTAL", total.asset.code,
      total.asset.type === "issued" ? total.asset.issuer : total.asset.type === "pool" ? total.asset.poolId : "",
      "", total.label, "",
      `Money in ${stroopsToAmount(total.moneyInStroops)}, money out ${stroopsToAmount(total.moneyOutStroops)}, ${total.count} movement(s)`]);
  }
  return rows.map((row) => row.map((cell, j) => j === 5 && /^-?\d+\.\d{7}$/.test(cell) ? `"${cell}"` : csvCell(cell)).join(",")).join("\r\n") + "\r\n";
}
