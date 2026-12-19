import type { Result } from "../result";
import { describeClassicOperation, type InspectionRisk } from "./transaction-inspector";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";

/**
 * Read-only plain-language activity of one Testnet account, from Horizon `/accounts/{id}/operations`.
 *
 * Descriptions come from `describeClassicOperation` in the transaction inspector: there is no second
 * set of sentences. All ledger text is plain text. A failed transaction is shown as failed, and an
 * operation type nobody wrote a description for is shown as "not explained", never hidden.
 */

export type ActivityCategory = "payments" | "settings" | "trading" | "other";

export interface ActivityRow {
  id: string;
  pagingToken: string;
  transactionHash: string;
  createdAt: string;
  horizonType: string;
  category: ActivityCategory;
  failed: boolean;
  explained: boolean;
  /** One plain sentence; failed rows start with "Failed:". */
  sentence: string;
  fields: { name: string; value: string }[];
  risks: InspectionRisk[];
}

export interface ActivityPage {
  rows: ActivityRow[];
  malformed: number;
  nextCursor: string | null;
}

export interface ActivityError {
  code: "invalid_address" | "unfunded_account" | "rate_limited" | "unavailable" | "malformed_response";
  message: string;
}

type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec => typeof value === "object" && value !== null && !Array.isArray(value);
const camel = (name: string) => name.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const METADATA = new Set(["id", "paging_token", "type", "type_i", "created_at", "transaction_hash", "transaction_successful", "source_account", "source_account_muxed", "source_account_muxed_id", "_links", "transaction"]);

const CATEGORY: Record<string, ActivityCategory> = {
  create_account: "payments", payment: "payments", path_payment_strict_receive: "payments", path_payment_strict_send: "payments",
  create_claimable_balance: "payments", claim_claimable_balance: "payments",
  set_options: "settings", change_trust: "settings", allow_trust: "settings", set_trust_line_flags: "settings", manage_data: "settings",
  bump_sequence: "settings", account_merge: "settings", begin_sponsoring_future_reserves: "settings", end_sponsoring_future_reserves: "settings", revoke_sponsorship: "settings",
  manage_sell_offer: "trading", manage_buy_offer: "trading", create_passive_sell_offer: "trading", liquidity_pool_deposit: "trading", liquidity_pool_withdraw: "trading",
};

function assetText(record: Rec, prefix: string): string | undefined {
  const type = record[`${prefix}asset_type`];
  if (type === "native") return "native";
  const code = record[`${prefix}asset_code`];
  const issuer = record[`${prefix}asset_issuer`];
  return typeof code === "string" && typeof issuer === "string" ? `${code}:${issuer}` : undefined;
}

/** Converts a Horizon operation record into the camelCase input the inspector describes. */
export function horizonToInspectorInput(record: Rec): { type: string; source?: string; [key: string]: unknown } {
  const type = camel(String(record.type));
  const input: { type: string; source?: string; [key: string]: unknown } = { type };
  if (typeof record.source_account === "string") input.source = record.source_account;
  for (const [key, value] of Object.entries(record)) {
    if (METADATA.has(key) || key.endsWith("asset_type") || key.endsWith("asset_code") || key.endsWith("asset_issuer")) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") input[camel(key)] = value;
  }
  if (type === "payment") {
    input.destination = record.to;
    input.asset = assetText(record, "");
  } else if (type === "createAccount") {
    input.destination = record.account;
    delete input.account;
  } else if (type === "changeTrust") {
    input.line = assetText(record, "") ?? (typeof record.liquidity_pool_id === "string" ? record.liquidity_pool_id : undefined);
  } else if (type === "pathPaymentStrictReceive" || type === "pathPaymentStrictSend") {
    input.destination = record.to;
    input.sendAsset = assetText(record, "source_");
    input.destAsset = assetText(record, "");
    input.sendAmount = record.source_amount;
    input.destAmount = record.amount;
  } else if (type === "setOptions") {
    if (typeof record.signer_key === "string") input.signer = `${record.signer_key} (weight ${String(record.signer_weight)})`;
    if (record.master_key_weight !== undefined) input.masterWeight = record.master_key_weight;
    if (record.low_threshold !== undefined) input.lowThreshold = record.low_threshold;
    if (record.med_threshold !== undefined) input.medThreshold = record.med_threshold;
    if (record.high_threshold !== undefined) input.highThreshold = record.high_threshold;
  } else if (type === "manageData") {
    input.name = record.name;
  } else if (type === "accountMerge") {
    input.destination = record.into;
  }
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as typeof input;
}

/** One Horizon record as an activity row; null when the record is malformed. */
export function describeHorizonOperation(record: unknown, account: string): ActivityRow | null {
  if (!isRecord(record) || typeof record.type !== "string" || !/^[a-z_]{1,64}$/.test(record.type)) return null;
  const { id, paging_token, transaction_hash, created_at } = record;
  if (typeof id !== "string" || !/^[0-9]{1,20}$/.test(id) || typeof paging_token !== "string" || !/^[0-9]{1,20}$/.test(paging_token)) return null;
  if (typeof transaction_hash !== "string" || !/^[0-9a-f]{64}$/.test(transaction_hash) || typeof created_at !== "string" || Number.isNaN(Date.parse(created_at))) return null;
  if (typeof record.transaction_successful !== "boolean") return null;
  const input = horizonToInspectorInput(record);
  const { operation, risks } = describeClassicOperation(input, account);
  const explained = !risks.some((risk) => risk.message.startsWith("Unknown operation type"));
  const failed = record.transaction_successful === false;
  const base = explained ? operation.explanation : `Not explained: Feyo has no description for the "${record.type}" operation.`;
  return {
    id, pagingToken: paging_token, transactionHash: transaction_hash, createdAt: created_at, horizonType: record.type,
    category: CATEGORY[record.type] ?? "other", failed, explained,
    sentence: failed ? `Failed: ${base}` : base,
    fields: operation.fields, risks,
  };
}

export function parseActivityPage(payload: unknown, account: string): Result<ActivityPage, ActivityError> {
  const records = isRecord(payload) && isRecord(payload._embedded) ? payload._embedded.records : undefined;
  if (!Array.isArray(records)) return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon returned an unexpected operations page." } };
  const rows: ActivityRow[] = [];
  let malformed = 0;
  let lastToken: string | null = null;
  for (const record of records) {
    if (isRecord(record) && typeof record.paging_token === "string") lastToken = record.paging_token;
    const row = describeHorizonOperation(record, account);
    if (row) rows.push(row);
    else malformed += 1;
  }
  return { ok: true, value: { rows, malformed, nextCursor: records.length === 0 ? null : lastToken } };
}

export async function fetchActivityPage(account: string, options: { cursor?: string; limit?: number; fetchImpl?: typeof fetch; horizonUrl?: string; signal?: AbortSignal } = {}): Promise<Result<ActivityPage, ActivityError>> {
  if (!isValidStellarPublicKey(account)) return { ok: false, error: { code: "invalid_address", message: "Connect a valid Testnet account first." } };
  const url = new URL(`${options.horizonUrl ?? STELLAR_TESTNET_HORIZON_URL}/accounts/${account}/operations`);
  url.searchParams.set("order", "desc");
  url.searchParams.set("limit", String(Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 200)));
  url.searchParams.set("include_failed", "true");
  if (options.cursor !== undefined) {
    if (!/^[0-9]{1,20}$/.test(options.cursor)) return { ok: false, error: { code: "invalid_address", message: "Invalid paging cursor." } };
    url.searchParams.set("cursor", options.cursor);
  }
  let response: Response;
  try {
    response = await (options.fetchImpl ?? globalThis.fetch.bind(globalThis))(url.toString(), { headers: { Accept: "application/hal+json, application/json" }, signal: options.signal });
  } catch {
    return { ok: false, error: { code: "unavailable", message: "Testnet Horizon could not be reached. Try again." } };
  }
  if (response.status === 404) return { ok: false, error: { code: "unfunded_account", message: "This account is not funded on Testnet yet, so it has no activity." } };
  if (response.status === 429) return { ok: false, error: { code: "rate_limited", message: "Testnet Horizon is rate limiting requests. Wait a moment, then try again." } };
  if (!response.ok) return { ok: false, error: { code: "unavailable", message: `Testnet Horizon answered with HTTP ${response.status}. Try again later.` } };
  try {
    return parseActivityPage(await response.json(), account);
  } catch {
    return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon returned an unreadable operations page." } };
  }
}

export interface ActivityList { rows: ActivityRow[]; malformed: number; nextCursor: string | null }

/** Appends an older page. Cursor paging has no gaps; operation IDs are de-duplicated as a second guard. */
export function appendActivity(list: ActivityList | null, page: ActivityPage): ActivityList {
  const seen = new Set(list?.rows.map((row) => row.id));
  return {
    rows: [...(list?.rows ?? []), ...page.rows.filter((row) => !seen.has(row.id))],
    malformed: (list?.malformed ?? 0) + page.malformed,
    nextCursor: page.nextCursor,
  };
}

export function filterActivity(rows: readonly ActivityRow[], category: ActivityCategory | "all"): ActivityRow[] {
  return category === "all" ? [...rows] : rows.filter((row) => row.category === category);
}

/** Hash search: loads one transaction's operations so the existing inspector view can explain it. */
export function transactionOperationsUrl(hash: string, horizonUrl = STELLAR_TESTNET_HORIZON_URL): string | null {
  return /^[0-9a-f]{64}$/.test(hash) ? `${horizonUrl}/transactions/${hash}/operations?limit=200&order=asc&include_failed=true` : null;
}
