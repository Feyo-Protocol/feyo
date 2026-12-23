import type { Result } from "../result";
import { isContractDestination, isValidStellarPublicKey } from "./address";
import { Account, Address, Contract, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { ACCOUNT_RPC_URL } from "./rpc-accounts";
import { STELLAR_TESTNET_PASSPHRASE } from "./network";

/**
 * Read-only SEP-41 token display helpers. The values come from simulated contract calls (`name`,
 * `symbol`, `decimals`, `balance`); a contract can return anything, so everything is checked here.
 * A name or symbol proves nothing: the UI must always show the contract address too.
 * Nothing here builds, signs or submits a transaction.
 */

export const TOKEN_STORAGE_KEY = "feyo.testnet.contract-tokens.v1";
export const TOKEN_LIMIT = 20;
export const MAX_TOKEN_TEXT = 32;
export const MAX_TOKEN_DECIMALS = 38;
const I128_MAX = (BigInt(1) << BigInt(127)) - BigInt(1);

export type TokenErrorCode = "invalid_address" | "not_a_token" | "bad_name" | "bad_symbol" | "bad_decimals" | "bad_balance";

export interface TokenError {
  code: TokenErrorCode;
  message: string;
}

export interface ContractTokenView {
  contract: string;
  name: string;
  symbol: string;
  decimals: number;
  /** Exact balance in the token's smallest unit. */
  raw: bigint;
  /** Exact decimal text for `raw` at `decimals` places. */
  balance: string;
}

/** Plain text only: no control characters, bounded length. Returns null for anything else. */
export function sanitizeTokenText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim();
  return cleaned.length === 0 ? null : cleaned.slice(0, MAX_TOKEN_TEXT);
}

/** Exact decimal text for an integer amount: `5` at 7 decimals is "0.0000005"; 0 decimals has no point. */
export function formatTokenAmount(raw: bigint, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_TOKEN_DECIMALS) throw new Error("Unsupported decimals.");
  const negative = raw < BigInt(0);
  const digits = (negative ? -raw : raw).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = decimals === 0 ? "" : digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? "." + fraction : ""}`;
}

function toBalance(value: unknown): bigint | null {
  let amount: bigint;
  try {
    if (typeof value === "bigint") amount = value;
    else if (typeof value === "string" && /^(?:0|[1-9][0-9]{0,38})$/.test(value)) amount = BigInt(value);
    else return null;
  } catch {
    return null;
  }
  return amount < BigInt(0) || amount > I128_MAX ? null : amount;
}

/** Combines the four decoded call results for one contract into a view, or a clear error. */
export function buildTokenView(contract: string, reads: { name: unknown; symbol: unknown; decimals: unknown; balance: unknown }): Result<ContractTokenView, TokenError> {
  if (!isContractDestination(contract)) return { ok: false, error: { code: "invalid_address", message: "Enter a Testnet contract address that starts with C." } };
  const fail = (code: TokenErrorCode, message: string): Result<ContractTokenView, TokenError> => ({ ok: false, error: { code, message } });
  const name = sanitizeTokenText(reads.name);
  if (name === null) return fail("bad_name", "The contract returned no usable name, so it may not be a SEP-41 token.");
  const symbol = sanitizeTokenText(reads.symbol);
  if (symbol === null) return fail("bad_symbol", "The contract returned no usable symbol, so it may not be a SEP-41 token.");
  const decimals = reads.decimals;
  if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0 || decimals > MAX_TOKEN_DECIMALS) return fail("bad_decimals", `The contract reported decimals outside 0 to ${MAX_TOKEN_DECIMALS}.`);
  const raw = toBalance(reads.balance);
  if (raw === null) return fail("bad_balance", "The contract returned a balance that is not a valid token amount.");
  return { ok: true, value: { contract, name, symbol, decimals, raw, balance: formatTokenAmount(raw, decimals) } };
}

/** Saved contract addresses for this browser. Damaged storage reads as an empty list. */
export function parseSavedTokens(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > TOKEN_LIMIT) return [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      if (!isContractDestination(entry) || seen.has(entry)) return [];
      seen.add(entry);
    }
    return [...seen];
  } catch {
    return [];
  }
}

export function addSavedToken(list: readonly string[], contract: string): Result<string[], TokenError> {
  if (!isContractDestination(contract)) return { ok: false, error: { code: "invalid_address", message: "Enter a Testnet contract address that starts with C." } };
  if (list.includes(contract)) return { ok: true, value: [...list] };
  if (list.length >= TOKEN_LIMIT) return { ok: false, error: { code: "invalid_address", message: `You can save up to ${TOKEN_LIMIT} tokens.` } };
  return { ok: true, value: [...list, contract] };
}

export const removeSavedToken = (list: readonly string[], contract: string): string[] => list.filter((entry) => entry !== contract);
export const serializeSavedTokens = (list: readonly string[]): string => JSON.stringify(list);

export interface ContractTokenReadOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

async function simulateRead(contract: string, method: string, source: string, args: Address[], options: ContractTokenReadOptions): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(source, "0"), {
    fee: "100", networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  }).addOperation(new Contract(contract).call(method, ...args.map((arg) => arg.toScVal()))).setTimeout(30).build();
  const response = await (options.fetchImpl ?? globalThis.fetch.bind(globalThis))(ACCOUNT_RPC_URL, {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: options.signal,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: { transaction: tx.toXDR() } }),
  });
  if (!response.ok) throw Error("Testnet RPC unavailable.");
  const body = await response.json() as { jsonrpc?: unknown; id?: unknown; error?: unknown; result?: Record<string, unknown> };
  const result = body.result;
  const rawResults = result?.results;
  const first = Array.isArray(rawResults) ? rawResults[0] as { xdr?: unknown; auth?: unknown } : undefined;
  if (body.jsonrpc !== "2.0" || body.id !== 1 || body.error || !result || !Array.isArray(result.results) || result.results.length !== 1 ||
      !Number.isSafeInteger(result.latestLedger) || Number(result.latestLedger) < 1 || typeof first?.xdr !== "string" ||
      !Array.isArray(first.auth) || first.auth.length !== 0) throw Error("The contract did not return a readable value.");
  return scValToNative(xdr.ScVal.fromXDR(first.xdr, "base64"));
}

/** Reads the four standard SEP-41 methods through Soroban simulation only. */
export async function readContractToken(contract: string, account: string, options: ContractTokenReadOptions = {}): Promise<ContractTokenView> {
  if (!isContractDestination(contract) || !isValidStellarPublicKey(account)) throw Error("Enter a valid Testnet contract and account.");
  const owner = new Address(account);
  const [name, symbol, decimals, balance] = await Promise.all([
    simulateRead(contract, "name", account, [], options),
    simulateRead(contract, "symbol", account, [], options),
    simulateRead(contract, "decimals", account, [], options),
    simulateRead(contract, "balance", account, [owner], options),
  ]);
  const checked = buildTokenView(contract, { name, symbol, decimals, balance });
  if (!checked.ok) throw Error(checked.error.message);
  return checked.value;
}
