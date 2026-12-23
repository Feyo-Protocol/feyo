/** Pure, exact-integer account-statement primitives. No live ledger claims are made here. */
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";
import { readStatementRevocations } from "./statement-revocations";

export type StatementAsset = { type: "native"; code: "XLM" } | { type: "issued"; code: string; issuer: string } | { type: "pool"; code: "Pool shares"; poolId: string };
export interface StatementEntry {
  id: string;
  createdAt: string;
  operation: string;
  asset: StatementAsset;
  /** Signed integer stroops; positive is credit, negative is debit. */
  deltaStroops: bigint;
  details: string;
  /** Horizon operation id (TOID) when the entry came from an effect. */
  operationId?: string;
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
  return asset.type === "native" ? "native:XLM" : asset.type === "pool" ? "pool:" + asset.poolId : "issued:" + asset.code + ":" + asset.issuer;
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
      if (entry.deltaStroops >= BigInt("0")) creditsStroops += entry.deltaStroops;
      else debitsStroops += -entry.deltaStroops;
    }
    const openingStroops = opening.get(id)?.stroops ?? BigInt("0");
    const actualClosingStroops = closing.get(id)?.stroops ?? BigInt("0");
    const expectedClosingStroops = openingStroops + creditsStroops - debitsStroops;
    const differenceStroops = actualClosingStroops - expectedClosingStroops;
    return {
      asset, openingStroops, creditsStroops, debitsStroops, expectedClosingStroops,
      actualClosingStroops, differenceStroops, reconciled: differenceStroops === BigInt("0") && opening.has(id) && closing.has(id) && openingStroops >= BigInt(0) && actualClosingStroops >= BigInt(0),
    };
  });
  return {
    entries, positions, unknownEffects,
    reconciled: unknownEffects.length === 0 && positions.every(item => item.reconciled),
  };
}
/** Quote every CSV cell and neutralize spreadsheet formula prefixes, including leading whitespace. */
export function csvCell(value: string): string {
  const unsafe = /^[\s]*[=+@＝＋－＠-]/.test(value) || /^[\t\r\n]/.test(value);
  const safe = unsafe ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function statementCsv(statement: AccountStatement): string {
  const rows = [["Date", "Effect ID", "Operation", "Asset", "Issuer or pool ID", "Delta", "Details", "Opening", "Credits", "Debits", "Expected closing", "Ledger closing", "Difference"]];
  for (const entry of statement.entries) rows.push([
    entry.createdAt, entry.id, entry.operation, entry.asset.code,
    entry.asset.type === "issued" ? entry.asset.issuer : entry.asset.type === "pool" ? entry.asset.poolId : "",
    stroopsToAmount(entry.deltaStroops), entry.details, "", "", "", "", "", "",
  ]);
  for (const unknown of statement.unknownEffects) rows.push([
    "", unknown.id, unknown.type, "", "", "", "NOT UNDERSTOOD: " + unknown.reason, "", "", "", "", "", "",
  ]);
  for (const position of statement.positions) rows.push([
    "", "", "RECONCILIATION", position.asset.code,
    position.asset.type === "issued" ? position.asset.issuer : position.asset.type === "pool" ? position.asset.poolId : "",
    "",
    "Difference = actual closing - (opening + credits - debits). " +
      (position.reconciled && statement.unknownEffects.length === 0 ? "Reconciled" : "NOT RECONCILED"),
    stroopsToAmount(position.openingStroops), stroopsToAmount(position.creditsStroops), stroopsToAmount(position.debitsStroops), stroopsToAmount(position.expectedClosingStroops), stroopsToAmount(position.actualClosingStroops), stroopsToAmount(position.differenceStroops),
  ]);
  return rows.map((row, i) => row.map((cell, j) => i > 0 && (j === 5 || j >= 7) && /^-?\d+\.\d{7}$/.test(cell) ? '"' + cell + '"' : csvCell(cell)).join(",")).join("\r\n") + "\r\n";
}

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const native: StatementAsset = { type: "native", code: "XLM" };
const validTime = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value));
const pool = (id: unknown): StatementAsset => {
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/i.test(id)) throw Error("Invalid liquidity pool ID");
  return { type: "pool", code: "Pool shares", poolId: id.toLowerCase() };
};
function issued(code: unknown, issuer: unknown): StatementAsset {
  if (typeof code !== "string" || !/^[A-Za-z0-9]{1,12}$/.test(code) || !isValidStellarPublicKey(issuer)) throw Error("Invalid issued asset");
  return { type: "issued", code, issuer };
}
function assetFields(row: Row, prefix = ""): StatementAsset {
  const type = row[prefix + "asset_type"];
  if (type === "native") return native;
  if (type === "liquidity_pool_shares") return pool(row[prefix + "liquidity_pool_id"]);
  if (type === "credit_alphanum4" || type === "credit_alphanum12") {
    const asset = issued(row[prefix + "asset_code"], row[prefix + "asset_issuer"]);
    if ((asset.code.length <= 4) !== (type === "credit_alphanum4")) throw Error("Asset type mismatch");
    return asset;
  }
  throw Error("Unknown asset type");
}
function canonical(asset: unknown): StatementAsset {
  if (asset === "native") return native;
  if (typeof asset !== "string" || asset.split(":").length !== 2) throw Error("Invalid canonical asset");
  return issued(...asset.split(":") as [string, string]);
}
function amount(value: unknown): bigint {
  if (typeof value !== "string") throw Error("Invalid ledger amount");
  return amountToStroops(value);
}
const metadataTypes = new Set(["account_removed", "account_thresholds_updated", "account_home_domain_updated", "account_flags_updated", "account_inflation_destination_updated", "signer_created", "signer_removed", "signer_updated", "trustline_created", "trustline_removed", "trustline_updated", "trustline_authorized", "trustline_deauthorized", "trustline_authorized_to_maintain_liabilities", "trustline_flags_updated", "offer_created", "offer_removed", "offer_updated", "data_created", "data_removed", "data_updated", "sequence_bumped", "claimable_balance_created", "claimable_balance_claimant_created", "claimable_balance_claimed", "claimable_balance_clawed_back", "account_sponsorship_created", "account_sponsorship_updated", "account_sponsorship_removed", "trustline_sponsorship_created", "trustline_sponsorship_updated", "trustline_sponsorship_removed", "data_sponsorship_created", "data_sponsorship_updated", "data_sponsorship_removed", "claimable_balance_sponsorship_created", "claimable_balance_sponsorship_updated", "claimable_balance_sponsorship_removed", "signer_sponsorship_created", "signer_sponsorship_updated", "signer_sponsorship_removed", "liquidity_pool_created", "liquidity_pool_removed"]);
const effectToken = /^([0-9]{1,20})-([0-9]{1,10})$/;
function opId(row: Row) {
  const token = typeof row.paging_token === "string" ? effectToken.exec(row.paging_token) : null;
  if (!token) throw Error("Invalid effect cursor");
  return token[1];
}
/** Normalize observed account effects. Claim metadata is accompanied by account
 * debit/credit; path-payment taker trades accompany its aggregate debit/credit.
 * Passive market makers instead receive trade effects as their balance changes. */
export function parseStatementEffects(rows: unknown[], source: string, understoodRevocations: ReadonlySet<string> = new Set()): { entries: StatementEntry[]; unknownEffects: StatementUnknownEffect[] } {
  const entries: StatementEntry[] = [], unknownEffects: StatementUnknownEffect[] = [];
  const pathDebits = new Set<string>();
  for (const row of rows) if (record(row) && row.account === source && row.type === "account_debited") {
    try { pathDebits.add(opId(row)); } catch { /* malformed effect is reported below */ }
  }
  for (const row of rows) {
    const id = record(row) && typeof row.id === "string" ? row.id : "unknown";
    const type = record(row) && typeof row.type === "string" ? row.type : "unknown";
    const deltas: StatementEntry[] = [];
    try {
      if (!record(row) || row.account !== source || !validTime(row.created_at) || !effectToken.test(String(row.paging_token)) || !effectToken.test(id) || tokenValue(id, true) !== tokenValue(String(row.paging_token), true)) throw Error("Malformed or unrelated effect");
      const at = row.created_at;
      const add = (asset: StatementAsset, delta: bigint, details = type) => {
        // Issuer credit issuance is not held in its own trustline.
        if (asset.type === "issued" && asset.issuer === source) return;
        deltas.push({ id: id + ":" + deltas.length, createdAt: at, operation: type, asset, deltaStroops: delta, details, operationId: opId(row) });
      };
      if (type === "account_created") add(native, amount(row.starting_balance));
      else if (type === "account_credited" || type === "account_debited") add(assetFields(row), (type === "account_debited" ? -BigInt(1) : BigInt(1)) * amount(row.amount));
      else if (type === "trade") {
        if (!pathDebits.has(opId(row))) { add(assetFields(row, "sold_"), -amount(row.sold_amount)); add(assetFields(row, "bought_"), amount(row.bought_amount)); }
      } else if (type === "liquidity_pool_trade") {
        if (!pathDebits.has(opId(row))) {
          if (!record(row.sold) || !record(row.bought)) throw Error("Malformed pool trade");
          // Horizon describes the pool's side, the account receives the pool's sold asset.
          add(canonical(row.sold.asset), amount(row.sold.amount)); add(canonical(row.bought.asset), -amount(row.bought.amount));
        }
      } else if (type === "liquidity_pool_deposited" || type === "liquidity_pool_withdrew") {
        const deposit = type === "liquidity_pool_deposited";
        const reserves = row[deposit ? "reserves_deposited" : "reserves_received"];
        if (!Array.isArray(reserves) || reserves.length !== 2 || !record(row.liquidity_pool)) throw Error("Malformed pool reserves");
        for (const reserve of reserves) {
          if (!record(reserve)) throw Error("Malformed pool reserve");
          add(canonical(reserve.asset), (deposit ? -BigInt(1) : BigInt(1)) * amount(reserve.amount));
        }
        add(pool(row.liquidity_pool.id), (deposit ? BigInt(1) : -BigInt(1)) * amount(row[deposit ? "shares_received" : "shares_redeemed"]));
      } else if (type === "liquidity_pool_revoked") {
        // Revocation attribution depends on the affected trustor, not only the operation source.
        if (!understoodRevocations.has(opId(row))) throw Error("Pool revocation requires trustor attribution from ledger entry changes");
      } else if (!metadataTypes.has(type)) throw Error("Effect type not understood");
      entries.push(...deltas);
    } catch (e) { unknownEffects.push({ id, type, reason: e instanceof Error ? e.message : "Malformed effect" }); }
  }
  return { entries, unknownEffects };
}
export function parseStatementFees(rows: unknown[], source: string): { entries: StatementEntry[]; unknownEffects: StatementUnknownEffect[] } {
  const entries: StatementEntry[] = [], unknownEffects: StatementUnknownEffect[] = [];
  for (const row of rows) {
    try {
      if (!record(row) || typeof row.hash !== "string" || !/^[a-f0-9]{64}$/.test(row.hash) || !validTime(row.created_at) ||
          !isValidStellarPublicKey(row.fee_account)) throw Error("Malformed transaction or fee payer");
      if (row.fee_account !== source) continue;
      const fee = row.fee_charged;
      if ((typeof fee !== "string" && typeof fee !== "number") || !/^\d{1,19}$/.test(String(fee)) || (typeof fee === "number" && !Number.isSafeInteger(fee))) throw Error("Malformed charged fee");
      const delta = BigInt(fee);
      if (delta > MAX_STELLAR_STROOPS) throw Error("Fee out of range");
      entries.push({ id: row.hash, createdAt: row.created_at, operation: "network_fee", asset: native, deltaStroops: -delta, details: row.successful === false ? "Fee charged for failed transaction" : "Charged transaction fee" });
    } catch (e) { unknownEffects.push({ id: record(row) ? String(row.hash ?? "unknown") : "unknown", type: "network_fee", reason: e instanceof Error ? e.message : "Unknown fee" }); }
  }
  return { entries, unknownEffects };
}
type Balance = { asset: StatementAsset; stroops: bigint };
function observedBalances(body: unknown, source: string): Balance[] {
  if (!record(body) || body.account_id !== source || !Array.isArray(body.balances)) throw Error("Account balances could not be retrieved.");
  const positions = new Map<string, Balance>();
  for (const row of body.balances) {
    if (!record(row)) throw Error("Malformed balance");
    const asset = assetFields(row);
    if (positions.has(key(asset))) throw Error("Duplicate account asset");
    positions.set(key(asset), { asset, stroops: amount(row.balance) });
  }
  return [...positions.values()];
}
function changeBalances(base: Balance[], entries: StatementEntry[], sign: bigint, assets: StatementAsset[]): Balance[] {
  const values = new Map<string, Balance>(base.map(b => [key(b.asset), { ...b }]));
  for (const asset of assets) if (!values.has(key(asset))) values.set(key(asset), { asset, stroops: BigInt(0) });
  for (const e of entries) {
    const id = key(e.asset);
    const b = values.get(id) ?? { asset: e.asset, stroops: BigInt(0) };
    values.set(id, { asset: b.asset, stroops: b.stroops + sign * e.deltaStroops });
  }
  return [...values.values()];
}

export interface StatementReport { statement: AccountStatement; snapshotLedger: string; snapshotAt: string; start: string; end: string; }
type StatementResult = { ok: true; value: StatementReport } | { ok: false; message: string };
type StatementRead = { fetchImpl?: typeof fetch; signal?: AbortSignal; now?: () => Date; maxPages?: number };
const PAGE_LIMIT = 200;
const MAX_PAGES = 100;
function dateBoundary(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error("Select valid UTC dates.");
  const t = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== date) throw Error("Select valid UTC dates.");
  return t;
}
function tokenValue(token: string, effects: boolean): bigint {
  const match = effects ? effectToken.exec(token) : /^(\d{1,20})$/.exec(token);
  if (!match) throw Error("Malformed history cursor");
  return BigInt(match[1]) * BigInt(10000000000) + BigInt(effects ? match[2] : "0");
}

/** Fetch a snapshot and both full streams. Fix a ledger ceiling so new arrivals
 * cannot move closing balances or introduce duplicates during cursor paging.
 * Opening is rolled forward from creation; closing is independently anchored
 * at observed current balance and rolled backward through post-range history. */
export async function fetchAccountStatement(source: string, start: string, end: string, options: StatementRead = {}): Promise<StatementResult> {
  if (!isValidStellarPublicKey(source)) return { ok: false, message: "Connect a valid Testnet account." };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const from = dateBoundary(start), until = dateBoundary(end) + 86400000;
    if (from >= until || until - from > 366 * 86400000 || from > (options.now?.() ?? new Date()).getTime()) throw Error("Choose a UTC date range of up to 366 days.");
    if (options.signal?.aborted) throw Error("Statement cancelled.");
    const deadline = new Promise<never>((_, reject) => {
      cancel = () => { controller.abort(); reject(Error("Statement cancelled or timed out.")); };
      timer = setTimeout(cancel, 60000);
      options.signal?.addEventListener("abort", cancel, { once: true });
    });
    async function get(path: string, allowMissingAccount = false) {
      if (controller.signal.aborted) throw Error("Statement cancelled.");
      const response = await (options.fetchImpl ?? fetch)(STELLAR_TESTNET_HORIZON_URL + path, { cache: "no-store", redirect: "error", signal: controller.signal, headers: { Accept: "application/json" } });
      if (!response.ok && !(allowMissingAccount && response.status === 404)) throw Error("Testnet Horizon history unavailable (HTTP " + response.status + ").");
      const body: unknown = await response.json();
      return { response, body };
    }
    const work = async (): Promise<StatementResult> => {
      const { response, body } = await get("/accounts/" + source, true);
      const absent = response.status === 404;
      if (absent && (!record(body) || body.status !== 404 || body.type !== "https://stellar.org/horizon-errors/not_found")) throw Error("Account absence not independently established.");
      const close = absent ? [] : observedBalances(body, source);
      const ledger = response.headers.get("Latest-Ledger");
      if (!ledger || !/^\d{1,10}$/.test(ledger)) throw Error("Horizon did not provide a consistent account snapshot ledger.");
      const { body: ledgerBody } = await get("/ledgers/" + ledger);
      if (!record(ledgerBody) || String(ledgerBody.sequence) !== ledger || !validTime(ledgerBody.closed_at)) throw Error("Snapshot ledger could not be verified.");
      const snapshotAt = ledgerBody.closed_at;
      if (from > Date.parse(snapshotAt)) throw Error("The requested range begins after the snapshot.");
      const ceiling = (BigInt(ledger) + BigInt(1)) << BigInt(32);
      async function pages(kind: "effects" | "transactions"): Promise<Row[]> {
        const effects = kind === "effects";
        const records: Row[] = [];
        let cursor: string | null = null;
        let last: bigint | null = null;
        for (let page = 0; page < Math.min(MAX_PAGES, options.maxPages ?? MAX_PAGES); page++) {
          const query = new URLSearchParams({ order: "asc", limit: String(PAGE_LIMIT) });
          if (!effects) query.set("include_failed", "true");
          if (cursor) query.set("cursor", cursor);
          const { body: data } = await get("/accounts/" + source + "/" + kind + "?" + query);
          if (!record(data) || !record(data._embedded) || !Array.isArray(data._embedded.records) || data._embedded.records.length > PAGE_LIMIT) throw Error("Malformed " + kind + " page.");
          for (const row of data._embedded.records) {
            if (!record(row) || typeof row.paging_token !== "string" || !validTime(row.created_at)) throw Error("Malformed history row.");
            const token = tokenValue(row.paging_token, effects);
            if (last !== null && token <= last) throw Error("Repeated or out-of-order " + kind + " cursor; statement incomplete.");
            last = token;
            const base = BigInt(row.paging_token.split("-")[0]);
            if (base >= ceiling) return records;
            if (Date.parse(row.created_at) > Date.parse(snapshotAt)) throw Error("History exceeds snapshot close time.");
            records.push(row); cursor = row.paging_token;
          }
          if (data._embedded.records.length < PAGE_LIMIT) return records;
        }
        throw Error("History page limit reached; no complete statement can be generated.");
      }
      const [effects, transactions] = await Promise.all([pages("effects"), pages("transactions")]);
      const revocations = await readStatementRevocations(transactions, source, options.fetchImpl ?? fetch, controller.signal);
      const e = parseStatementEffects(effects, source, revocations.understood), f = parseStatementFees(transactions, source);
      const unknown = [...e.unknownEffects, ...f.unknownEffects, ...revocations.unknownEffects];
      if (absent && effects.at(-1)?.type !== "account_removed") unknown.push({ id: "history", type: "history_end", reason: "Account absent but final merge/removal is missing; a zero closing balance cannot be established." });
      if (effects[0]?.type !== "account_created") unknown.push({ id: "history", type: "history_origin", reason: "Account creation is missing; retained history cannot establish a complete opening balance." });
      const all = [...e.entries, ...f.entries, ...revocations.entries].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
      const assets = [...close.map(b => b.asset), ...all.map(entry => entry.asset)];
      const opening = changeBalances([], all.filter(x => Date.parse(x.createdAt) < from), BigInt(1), assets);
      const closing = changeBalances(close, all.filter(x => Date.parse(x.createdAt) >= until), -BigInt(1), assets);
      const selected = all.filter(x => Date.parse(x.createdAt) >= from && Date.parse(x.createdAt) < until);
      return { ok: true, value: { statement: reconcileStatement(selected, opening, closing, unknown), snapshotLedger: ledger, snapshotAt, start, end } };
    };
    return await Promise.race([work(), deadline]);
  } catch (e) { return { ok: false, message: e instanceof Error ? e.message : "Could not generate statement." }; }
  finally { if (timer) clearTimeout(timer); if (cancel) options.signal?.removeEventListener("abort", cancel); controller.abort(); }
}
