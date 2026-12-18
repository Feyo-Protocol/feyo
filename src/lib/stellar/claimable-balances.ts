import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";

export interface ClaimableAsset {
  type: "native" | "issued";
  code: string;
  issuer?: string;
}
export interface ClaimableBalance {
  id: string;
  sponsor: string;
  asset: ClaimableAsset;
  amount: string;
  /** The ledger close timestamp at which this balance was created. */
  createdAt: string | null;
  condition: unknown;
}
export interface ClaimablePage {
  balances: ClaimableBalance[];
  nextCursor: string | null;
}
export type ClaimStatus =
  | { state: "can_claim_now" }
  | { state: "can_claim_from"; timestamp: string }
  | { state: "expired" }
  | { state: "not_supported" };

export type ClaimableResult =
  | { ok: true; value: ClaimablePage }
  | { ok: false; error: string };

// Claimable-balance IDs encode a 4-byte XDR discriminant plus a 32-byte hash.
export const CLAIMABLE_ID = /^00000000[0-9a-f]{64}$/i;
const AMOUNT = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,7})?$/;
// Horizon claimable-balance paging tokens can include the balance ID.
const CURSOR = /^(?:[0-9]{1,24}(?:-[0-9a-f]{72})?|00000000[0-9a-f]{64})$/i;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function positiveSeconds(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^[0-9]{1,18}$/.test(value)) return null;
  return BigInt(value);
}
export function parseClaimableBalance(value: unknown, account: string): ClaimableBalance | null {
  if (!record(value) || typeof value.id !== "string" || !CLAIMABLE_ID.test(value.id) ||
      typeof value.amount !== "string" || !AMOUNT.test(value.amount) ||
      !isValidStellarPublicKey(value.sponsor) || !Array.isArray(value.claimants)) return null;
  const [whole, frac = ""] = value.amount.split(".");
  const units = BigInt(whole) * BigInt(10000000) + BigInt(frac.padEnd(7, "0"));
  if (units <= BigInt(0) || units > BigInt("9223372036854775807")) return null;
  const claimants = value.claimants.filter(item => record(item) && item.destination === account);
  if (claimants.length !== 1 || !record(claimants[0])) return null;
  const rawAsset = value.asset;
  let asset: ClaimableAsset;
  if (rawAsset === "native") asset = { type: "native", code: "XLM" };
  else if (typeof rawAsset === "string") {
    const separator = rawAsset.indexOf(":");
    const code = rawAsset.slice(0, separator);
    const issuer = rawAsset.slice(separator + 1);
    if (separator < 1 || !ASSET_CODE.test(code) || !isValidStellarPublicKey(issuer)) return null;
    asset = { type: "issued", code, issuer };
  } else return null;
  return {
    id: value.id.toLowerCase(), sponsor: value.sponsor, asset, amount: value.amount,
    createdAt: typeof value.created_at === "string" && Number.isFinite(Date.parse(value.created_at)) ? value.created_at : null, condition: claimants[0].predicate,
  };
}

function validPredicateKeys(predicate: Record<string, unknown>): boolean {
  const keys = Object.keys(predicate);
  return keys.length === 1 || (keys.length === 2 && "abs_before" in predicate && "abs_before_epoch" in predicate);
}
function absoluteCutoff(predicate: Record<string, unknown>): bigint | null {
  const raw = predicate.abs_before;
  const iso = typeof raw === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(raw) ? Date.parse(raw) : NaN;
  const fromTime = Number.isFinite(iso) ? BigInt(iso / 1000) : positiveSeconds(raw);
  if (!("abs_before_epoch" in predicate)) return fromTime;
  const epoch = positiveSeconds(predicate.abs_before_epoch);
  return "abs_before" in predicate && fromTime !== epoch ? null : epoch;
}

/** Stellar predicates use strict less-than at their cut-off second. */
function evaluateAt(predicate: unknown, at: bigint, created: bigint | null, depth = 0): boolean | null {
  if (!record(predicate) || depth > 4 || !validPredicateKeys(predicate)) return null;
  if ("unconditional" in predicate) return predicate.unconditional === true ? true : null;
  if ("abs_before" in predicate || "abs_before_epoch" in predicate) {
    const cutoff = absoluteCutoff(predicate);
    return cutoff === null ? null : at < cutoff;
  }
  if ("rel_before" in predicate) {
    const seconds = positiveSeconds(predicate.rel_before);
    return seconds === null || created === null ? null : at < created + seconds;
  }
  if ("not" in predicate) {
    const v = evaluateAt(predicate.not, at, created, depth + 1);
    return v === null ? null : !v;
  }
  if ("and" in predicate || "or" in predicate) {
    const isAnd = "and" in predicate;
    const predicates = isAnd ? predicate.and : predicate.or;
    if (!Array.isArray(predicates) || predicates.length !== 2) return null;
    const left = evaluateAt(predicates[0], at, created, depth + 1);
    const right = evaluateAt(predicates[1], at, created, depth + 1);
    if (left === null || right === null) return null;
    return isAnd ? left && right : left || right;
  }
  return null;
}
function cutoffs(predicate: unknown, created: bigint | null, output: bigint[], depth = 0): boolean {
  if (!record(predicate) || !validPredicateKeys(predicate) || depth > 4) return false;
  if ("unconditional" in predicate) return predicate.unconditional === true;
  if ("abs_before" in predicate || "abs_before_epoch" in predicate || "rel_before" in predicate) {
    const relative = "rel_before" in predicate;
    const value = relative ? positiveSeconds(predicate.rel_before) : absoluteCutoff(predicate);
    if (value === null || (relative && created === null)) return false;
    output.push(relative && created !== null ? created + value : value);
    return true;
  }
  if ("not" in predicate) return cutoffs(predicate.not, created, output, depth + 1);
  if ("and" in predicate || "or" in predicate) {
    const branches = "and" in predicate ? predicate.and : predicate.or;
    return Array.isArray(branches) && branches.length === 2 &&
      cutoffs(branches[0], created, output, depth + 1) &&
      cutoffs(branches[1], created, output, depth + 1);
  }
  return false;
}

/** Evaluate predicate at the exact second and at each possible future transition. */
export function evaluateClaimCondition(condition: unknown, createdAt: string | null, nowSeconds: bigint): ClaimStatus {
  const millis = createdAt === null ? NaN : Date.parse(createdAt);
  if (nowSeconds < BigInt(0)) return { state: "not_supported" };
  const created = Number.isFinite(millis) ? BigInt(Math.floor(millis / 1000)) : null;
  const deadlines: bigint[] = [];
  if (!cutoffs(condition, created, deadlines)) return { state: "not_supported" };
  const result = evaluateAt(condition, nowSeconds, created);
  if (result === null) return { state: "not_supported" };
  if (result) return { state: "can_claim_now" };
  const future = [...new Set(deadlines.filter(v => v > nowSeconds).map(String))]
    .map(BigInt).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  for (const at of future) {
    const evaluated = evaluateAt(condition, at, created);
    if (evaluated === null) return { state: "not_supported" };
    if (evaluated) return { state: "can_claim_from", timestamp: at.toString() };
  }
  return { state: "expired" };
}

/** One strictly validated page, with opaque cursors and no automatic pagination. */
export async function fetchTestnetClaimableBalances(
  account: string, options: { fetchImpl?: typeof fetch; cursor?: string; signal?: AbortSignal } = {},
): Promise<ClaimableResult> {
  if (options.signal?.aborted) return { ok: false, error: "Lookup cancelled." };
  if (!isValidStellarPublicKey(account)) return { ok: false, error: "A valid connected G-account is required." };
  if (options.cursor && !CURSOR.test(options.cursor)) return { ok: false, error: "Invalid paging cursor." };
  const url = new URL(STELLAR_TESTNET_HORIZON_URL + "/claimable_balances");
  url.searchParams.set("claimant", account);
  url.searchParams.set("limit", "20");
  url.searchParams.set("order", "asc");
  if (options.cursor) url.searchParams.set("cursor", options.cursor);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  let rejectDeadline: ((error: Error) => void) | undefined;
  const deadline = new Promise<never>((_, reject) => { rejectDeadline = reject; });
  const timedOut = () => { controller.abort(); rejectDeadline?.(Error("Lookup cancelled or timed out")); };
  const timer = setTimeout(timedOut, 10_000);
  options.signal?.addEventListener("abort", timedOut, { once: true });
  try {
    const response = await Promise.race([deadline, (options.fetchImpl ?? fetch)(url.toString(), {
      method: "GET", headers: { Accept: "application/json" }, signal: controller.signal, cache: "no-store", redirect: "error",
    })]);
    if (!response.ok) return { ok: false, error: "Testnet Horizon returned HTTP " + response.status + "." };
    const body: unknown = await Promise.race([deadline, response.json()]);
    if (!record(body) || !record(body._embedded) || !Array.isArray(body._embedded.records)) {
      return { ok: false, error: "Malformed Testnet claimable-balance response." };
    }
    const balances: ClaimableBalance[] = [];
    const seen = new Set<string>();
    let lastCursor: string | null = null;
    for (const row of body._embedded.records) {
      if (!record(row) || typeof row.paging_token !== "string" || !CURSOR.test(row.paging_token)) {
        return { ok: false, error: "Malformed claimable balance paging token." };
      }
      const parsed = parseClaimableBalance(row, account);
      if (!parsed) return { ok: false, error: "Malformed or unrelated claimable balance; nothing was accepted." };
      if (seen.has(parsed.id)) return { ok: false, error: "Duplicate balance in the Horizon page." };
      seen.add(parsed.id);
      balances.push(parsed);
      if (row.paging_token === options.cursor || row.paging_token === lastCursor) return { ok: false, error: "Repeated claimable balance cursor." };
      lastCursor = row.paging_token;
    }
    return { ok: true, value: { balances, nextCursor: balances.length === 20 ? lastCursor : null } };
  } catch {
    return { ok: false, error: options.signal?.aborted ? "Lookup cancelled." : "Could not retrieve Testnet claimable balances. No funds were moved." };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    options.signal?.removeEventListener("abort", timedOut);
  }
}
