import { readHorizon, rpcDeadline, type ReadObservation } from "./read-provider";
import type { Result } from "../result";
import { readRpcAccount } from "./rpc-accounts";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";
import { calculateSpendableXlm, formatStroopsAsXlm } from "./spendable-xlm";

export { STELLAR_TESTNET_HORIZON_URL } from "./network";

/**
 * Read-only Stellar Testnet account balance service.
 *
 * This module only queries Horizon for public account data. It does not sign,
 * submit, or sponsor transactions, and it never accepts secret keys.
 */

/** Stellar amounts are decimal strings with up to seven fractional digits. */
const STELLAR_AMOUNT_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/;
const ASSET_CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;

export type StellarBalanceErrorCode =
  | "invalid_address"
  | "unfunded_account"
  | "network_error"
  | "endpoint_unavailable"
  | "malformed_response";

export interface StellarBalanceError {
  code: StellarBalanceErrorCode;
  message: string;
  details?: string;
  observation?: ReadObservation;
  /** Present for `endpoint_unavailable` responses. */
  httpStatus?: number;
}

export interface NativeAssetBalance {
  kind: "native";
  assetType: "native";
  /** Native lumens are always reported as XLM. */
  code: "XLM";
  /** Horizon decimal string; never converted to a JavaScript number. */
  balance: string;
  /** Present when latest-ledger reserve data was validated. */
  minimumReserve?: string;
  /** Native XLM committed to open offers. */
  sellingLiabilities?: string;
  /** Gross balance less reserve and selling liabilities. */
  spendable?: string;
  spendableStroops?: string;
}

export interface IssuedAssetBalance {
  kind: "issued";
  assetType: "credit_alphanum4" | "credit_alphanum12";
  code: string;
  issuer: string;
  /** Horizon decimal string; never converted to a JavaScript number. */
  balance: string;
}

export type StellarAssetBalance = NativeAssetBalance | IssuedAssetBalance;

export interface TestnetAccountBalances {
  address: string;
  network: "testnet";
  balances: StellarAssetBalance[];
  omittedPoolShares: number;
  rpcLedger?: number;
  reserveLedger?: number;
  observation?: ReadObservation;
}

export interface FetchTestnetBalancesOptions {
  /** Injected for deterministic tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Override for a self-hosted Testnet Horizon instance or test harness. */
  horizonUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface LatestTestnetBaseReserve {
  baseReserveInStroops: string;
  ledger: number;
}

export function parseLatestTestnetBaseReserve(payload: unknown): LatestTestnetBaseReserve | null {
  if (!isRecord(payload) || !isRecord(payload._embedded) || !Array.isArray(payload._embedded.records) || payload._embedded.records.length !== 1) return null;
  const latest = payload._embedded.records[0];
  if (!isRecord(latest) || !Number.isSafeInteger(latest.sequence) || Number(latest.sequence) < 1) return null;
  const value = latest.base_reserve_in_stroops;
  const validReserve = (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 0xffff_ffff) ||
    (typeof value === "string" && /^[1-9]\d{0,9}$/.test(value) && BigInt(value) <= BigInt(0xffff_ffff));
  return validReserve ? { baseReserveInStroops: String(value), ledger: Number(latest.sequence) } : null;
}

export async function fetchLatestTestnetBaseReserve(options: FetchTestnetBalancesOptions = {}): Promise<Result<LatestTestnetBaseReserve, StellarBalanceError>> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") return { ok: false, error: { code: "network_error", message: "No fetch implementation is available to read the current Testnet reserve." } };
  const horizonUrl = (options.horizonUrl ?? STELLAR_TESTNET_HORIZON_URL).replace(/\/+$/, "");
  const read = await readHorizon(`${horizonUrl}/ledgers?order=desc&limit=1`, fetchImpl, options.timeoutMs ?? 8_000, options.signal);
  if (read.kind === "malformed") return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon returned malformed latest-ledger reserve data." } };
  if (read.kind === "unavailable") return { ok: false, error: { code: "network_error", message: "Could not read the latest Testnet ledger reserve from Horizon.", details: read.details } };
  if (read.status < 200 || read.status >= 300) return { ok: false, error: { code: "endpoint_unavailable", message: `Testnet Horizon returned HTTP ${read.status} for latest-ledger reserve data.`, httpStatus: read.status, observation: read.observation } };
  const reserve = parseLatestTestnetBaseReserve(read.body);
  if (!reserve) return { ok: false, error: { code: "malformed_response", message: "Testnet Horizon did not provide a valid base_reserve_in_stroops for its latest ledger." } };
  return { ok: true, value: reserve };
}

/** Tracks the latest account request so a late response cannot replace newer UI state. */
export class LatestBalanceRequest {
  private sequence = 0;
  private address: string | null = null;

  begin(address: string): number {
    this.address = address;
    this.sequence += 1;
    return this.sequence;
  }

  isCurrent(token: number, address: string): boolean {
    return token === this.sequence && address === this.address;
  }

  getCurrentAddress(): string | null {
    return this.address;
  }

  invalidate(): void {
    this.sequence += 1;
    this.address = null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function malformed(details: string): Result<TestnetAccountBalances, StellarBalanceError> {
  return {
    ok: false,
    error: {
      code: "malformed_response",
      message: "Stellar Testnet Horizon returned an unexpected account payload.",
      details,
    },
  };
}

/**
 * Normalizes a Horizon account payload into native and issued balances.
 *
 * Liquidity pool shares are counted separately. Unknown asset types are rejected.
 */
export function parseTestnetAccountBalances(
  payload: unknown,
  expectedAddress: string,
  baseReserveInStroops?: string,
): Result<TestnetAccountBalances, StellarBalanceError> {
  if (!isRecord(payload)) {
    return malformed("Expected the account payload to be an object.");
  }

  if (payload.account_id !== expectedAddress) {
    return malformed(
      `Expected account_id to match the requested address, received ${JSON.stringify(payload.account_id)}.`
    );
  }

  if (!Array.isArray(payload.balances)) {
    return malformed("Expected a balances array.");
  }

  const balances: StellarAssetBalance[] = [];
  let omittedPoolShares = 0;
  let nativeCount = 0;

  for (const [index, entry] of payload.balances.entries()) {
    if (!isRecord(entry)) {
      return malformed(`Balance at index ${index} is not an object.`);
    }

    if (entry.asset_type === "liquidity_pool_shares") {
      omittedPoolShares += 1;
      continue;
    }

    if (typeof entry.balance !== "string" || !STELLAR_AMOUNT_PATTERN.test(entry.balance)) {
      return malformed(`Balance at index ${index} has an invalid amount.`);
    }

    if (entry.asset_type === "native") {
      nativeCount += 1;
      const native: NativeAssetBalance = {
        kind: "native",
        assetType: "native",
        code: "XLM",
        balance: entry.balance,
      };
      if (baseReserveInStroops !== undefined) {
        const spendable = calculateSpendableXlm({
          balance: entry.balance,
          sellingLiabilities: entry.selling_liabilities,
          subentryCount: payload.subentry_count,
          numSponsoring: payload.num_sponsoring,
          numSponsored: payload.num_sponsored,
          baseReserveInStroops,
        });
        if (!spendable) return malformed("Native balance, selling liabilities, account sponsorship counters, or latest-ledger reserve was invalid.");
        native.minimumReserve = formatStroopsAsXlm(spendable.minimumReserveStroops);
        native.sellingLiabilities = formatStroopsAsXlm(spendable.sellingLiabilitiesStroops);
        native.spendable = formatStroopsAsXlm(spendable.spendableStroops);
        native.spendableStroops = spendable.spendableStroops.toString();
      }
      balances.push({
        ...native,
      });
      continue;
    }

    if (entry.asset_type === "credit_alphanum4" || entry.asset_type === "credit_alphanum12") {
      const code = entry.asset_code;
      const issuer = entry.asset_issuer;

      if (typeof code !== "string" || !ASSET_CODE_PATTERN.test(code)) {
        return malformed(`Balance at index ${index} has an invalid asset_code.`);
      }
      if (!isValidStellarPublicKey(issuer)) {
        return malformed(`Balance at index ${index} has an invalid asset_issuer.`);
      }

      balances.push({
        kind: "issued",
        assetType: entry.asset_type,
        code,
        issuer,
        balance: entry.balance,
      });
      continue;
    }

    return malformed(
      `Balance at index ${index} uses unsupported asset_type ${JSON.stringify(entry.asset_type)}.`
    );
  }

  if (baseReserveInStroops !== undefined && nativeCount !== 1) {
    return malformed("Expected exactly one native XLM balance to calculate spendable funds.");
  }

  return {
    ok: true,
    value: {
      address: expectedAddress,
      network: "testnet",
      balances,
      omittedPoolShares,
    },
  };
}

/**
 * Fetches read-only Stellar Testnet balances for a public account.
 *
 * The function validates the address before any request and distinguishes
 * invalid input, unfunded accounts, network failures, unavailable Horizon
 * endpoints and malformed payloads.
 */
export async function fetchTestnetAccountBalances(
  address: unknown,
  options: FetchTestnetBalancesOptions = {}
): Promise<Result<TestnetAccountBalances, StellarBalanceError>> {
  if (!isValidStellarPublicKey(address)) {
    return {
      ok: false,
      error: {
        code: "invalid_address",
        message:
          "Expected a Stellar public key (G..., 56 characters). Secret keys and malformed addresses are rejected.",
      },
    };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "No fetch implementation is available to reach Stellar Testnet Horizon.",
      },
    };
  }

  const horizonUrl = (options.horizonUrl ?? STELLAR_TESTNET_HORIZON_URL).replace(/\/+$/, "");
  const url = `${horizonUrl}/accounts/${encodeURIComponent(address)}`;

  const timeout = options.timeoutMs ?? 8_000;
  const read = await readHorizon(url, fetchImpl, timeout, options.signal);
  if (read.kind === "malformed") return malformed("Response body was not valid JSON.");
  if (read.kind === "response" && read.status < 500) {
    if (read.status === 404) return { ok: false, error: { code: "unfunded_account", message: "This account is not funded on Stellar Testnet. Fund it with Friendbot or another Testnet source before querying balances.", httpStatus: 404, observation: read.observation } };
    if (read.status < 200 || read.status >= 300) return { ok: false, error: { code: "endpoint_unavailable", message: `Stellar Testnet Horizon returned HTTP ${read.status}. Try again later.`, httpStatus: read.status, observation: read.observation } };
    const reserve = await fetchLatestTestnetBaseReserve({ fetchImpl, horizonUrl, signal: options.signal, timeoutMs: timeout });
    if (!reserve.ok) return { ok: false, error: reserve.error };
    const parsed = parseTestnetAccountBalances(read.body, address, reserve.value.baseReserveInStroops);
    return parsed.ok ? { ok: true, value: { ...parsed.value, reserveLedger: reserve.value.ledger, observation: read.observation } } : parsed;
  }
  // RPC can only query explicit ledger keys, not enumerate unknown trustlines.
  try {
    const rpc = await rpcDeadline(signal => readRpcAccount(address, [], fetchImpl, signal), timeout, options.signal);
    const observation = { provider: "Stellar RPC" as const, ledger: rpc.ledger };
    if (rpc.status === "not_found") return { ok: false, error: { code: "unfunded_account", message: "Account not found on Stellar Testnet RPC.", observation } };
    const reserve = await fetchLatestTestnetBaseReserve({ fetchImpl, horizonUrl, signal: options.signal, timeoutMs: timeout });
    // A degraded read-only native portfolio remains visible. Unknown spendable
    // funds still fail closed in preview and pre-broadcast authorization.
    const parsed = parseTestnetAccountBalances(rpc.account, address, reserve.ok ? reserve.value.baseReserveInStroops : undefined);
    if (parsed.ok) return { ok: true, value: { ...parsed.value, rpcLedger: rpc.ledger, ...(reserve.ok ? { reserveLedger: reserve.value.ledger } : {}), observation } };
    return { ok: false, error: { ...parsed.error, message: "Stellar RPC returned malformed account data.", observation } };
  } catch {
    return { ok: false, error: { code: read.kind === "response" ? "endpoint_unavailable" : "network_error", message: "Could not read account balances from Horizon or Stellar RPC.", ...(read.kind === "response" ? { httpStatus: read.status } : { details: read.details }) } };
  }
}
