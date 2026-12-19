import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";
import { readHorizon } from "./read-provider";

const pageSize = 10;
const codePattern = /^[a-z0-9]{1,12}$/i;

export interface LedgerAsset {
  code: string;
  issuer: string;
  cursor: string;
  accounts: number | null;
  approvalRequired: boolean | null;
  canFreeze: boolean | null;
  immutableFlags: boolean | null;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function boolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function parseAssetRecord(value: unknown, code: string, issuer?: string): LedgerAsset | null {
  const asset = record(value);
  if (!asset || asset.asset_code !== code || !isValidStellarPublicKey(asset.asset_issuer)
    || (issuer && issuer !== asset.asset_issuer)
    || asset.asset_type !== (code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12")
    || typeof asset.paging_token !== "string" || !asset.paging_token || asset.paging_token.length > 200) return null;
  const counts = record(asset.accounts);
  const groups = [counts?.authorized, counts?.authorized_to_maintain_liabilities, counts?.unauthorized];
  const flags = record(asset.flags);
  const total = groups.every(isCount) ? groups.reduce((sum, count) => sum + count, 0) : null;
  return {
    code, issuer: asset.asset_issuer, cursor: asset.paging_token,
    accounts: isCount(total) ? total : null,
    approvalRequired: boolean(flags?.auth_required),
    canFreeze: boolean(flags?.auth_revocable),
    immutableFlags: boolean(flags?.auth_immutable),
  };
}

async function read(path: string, fetchImpl: typeof fetch, signal?: AbortSignal) {
  return readHorizon(STELLAR_TESTNET_HORIZON_URL + path, fetchImpl, 20_000, signal);
}

function records(body: unknown): unknown[] | undefined {
  const values = record(record(body)?._embedded)?.records;
  return Array.isArray(values) ? values : undefined;
}

export async function searchTestnetAssets(
  code: string, issuer?: string, cursor?: string, signal?: AbortSignal, fetchImpl = fetch,
) {
  if (!codePattern.test(code) || (issuer && !isValidStellarPublicKey(issuer))) {
    return { ok: false as const, message: "Enter an exact 1–12 character asset code and, optionally, a valid issuer G-address." };
  }
  const params = new URLSearchParams({ asset_code: code, limit: String(pageSize), order: "asc" });
  if (issuer) params.set("asset_issuer", issuer);
  if (cursor) params.set("cursor", cursor);
  const result = await read("/assets?" + params, fetchImpl, signal);
  if (result.kind !== "response" || result.status !== 200) return {
    ok: false as const,
    message: result.kind === "response" && result.status === 429
      ? "Horizon rate-limited this search. Try again shortly." : "The Testnet asset directory is unavailable. Try again.",
  };
  const rows = records(result.body);
  if (!rows || rows.length > pageSize) return { ok: false as const, message: "Horizon returned an invalid asset page." };
  const parsed = rows.map((row) => parseAssetRecord(row, code, issuer));
  if (parsed.some((item) => item === null)) return { ok: false as const, message: "Horizon returned an invalid asset record." };
  const assets = parsed.filter((item) => item !== null);
  const last = assets.at(-1)?.cursor;
  return { ok: true as const, assets, next: assets.length === pageSize && last !== cursor ? last : undefined };
}

export async function readIssuerDetails(issuer: string, signal?: AbortSignal, fetchImpl = fetch) {
  if (!isValidStellarPublicKey(issuer)) return { domain: null, firstTransaction: null, issuance: null };
  const path = "/accounts/" + encodeURIComponent(issuer);
  const [account, history] = await Promise.all([
    read(path, fetchImpl, signal),
    read(path + "/transactions?order=asc&limit=1", fetchImpl, signal),
  ]);
  const body = account.kind === "response" && account.status === 200 ? record(account.body) : undefined;
  const details = body?.account_id === issuer ? body : undefined;
  const threshold = record(details?.thresholds)?.med_threshold;
  const signers = details?.signers;
  const weights = Array.isArray(signers) ? signers.map(signer => record(signer)?.weight) : undefined;
  const issuance = isCount(threshold) && threshold > 0 && weights?.every(isCount)
    ? (weights.reduce((sum, weight) => sum + weight, 0) < threshold
      ? "Listed signer weights cannot meet the current payment threshold"
      : "Listed signer weights meet the payment threshold; signer access is unknown")
    : null;
  const first = history.kind === "response" && history.status === 200
    ? record(records(history.body)?.[0])?.created_at : undefined;
  return {
    domain: details ? (typeof details.home_domain === "string" && details.home_domain ? details.home_domain : "None published") : null,
    firstTransaction: typeof first === "string" && Number.isFinite(Date.parse(first)) ? first : null,
    issuance,
  };
}
