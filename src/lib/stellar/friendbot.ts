import type { Result } from "../result";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_FRIENDBOT_URL } from "./network";
import {
  fetchTestnetAccountBalances,
  type StellarBalanceError,
  type TestnetAccountBalances,
} from "./account-balances";

/**
 * Testnet-only account funding through Friendbot.
 *
 * Friendbot creates a Testnet account with free test XLM (no real value). This module only asks
 * for funding; it never signs or submits a transaction. A funded answer is not trusted on its own:
 * `fundAndReadBalance` reads the balance again from Horizon afterwards.
 */

export const FRIENDBOT_URL = STELLAR_TESTNET_FRIENDBOT_URL;

export type FriendbotResult =
  | { status: "funded" }
  | { status: "already_funded" }
  | { status: "rate_limited"; message: string }
  | { status: "unavailable"; message: string };

export interface FriendbotOptions {
  fetchImpl?: typeof fetch;
  friendbotUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const unavailable = (message: string): FriendbotResult => ({ status: "unavailable", message });

/** Asks Friendbot to fund one Testnet account. */
export async function requestFriendbotFunding(account: string, options: FriendbotOptions = {}): Promise<FriendbotResult> {
  if (!isValidStellarPublicKey(account)) return unavailable("Connect a valid Testnet account first.");
  const url = new URL(options.friendbotUrl ?? FRIENDBOT_URL);
  url.searchParams.set("addr", account);
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await (options.fetchImpl ?? globalThis.fetch.bind(globalThis))(url.toString(), { headers: { Accept: "application/json" }, signal });
  } catch {
    return unavailable("Friendbot could not be reached. Try again later.");
  }
  if (response.ok) return { status: "funded" };
  if (response.status === 429) return { status: "rate_limited", message: "Friendbot is rate limiting requests. Wait a moment, then try again." };
  if (response.status === 400) {
    const text = await response.text().catch(() => "");
    if (/op_already_exists|createAccountAlreadyExist|already funded/i.test(text)) return { status: "already_funded" };
  }
  return unavailable(`Friendbot answered with HTTP ${response.status}. Try again later.`);
}

/**
 * Returns a funding function that sends one request per account at a time, so a double click
 * shares the request already in flight instead of sending another.
 */
export function createFriendbotFunder(options: FriendbotOptions = {}): (account: string) => Promise<FriendbotResult> {
  const inFlight = new Map<string, Promise<FriendbotResult>>();
  return (account) => {
    const running = inFlight.get(account);
    if (running) return running;
    const request = requestFriendbotFunding(account, options).finally(() => inFlight.delete(account));
    inFlight.set(account, request);
    return request;
  };
}

export interface FundingOutcome {
  result: FriendbotResult;
  /** Balances read from Horizon after a funded answer; null when nothing was read or the read failed. */
  balances: TestnetAccountBalances | null;
}

export interface FundAndReadDeps {
  fund: (account: string) => Promise<FriendbotResult>;
  readBalances?: (account: string) => Promise<Result<TestnetAccountBalances, StellarBalanceError>>;
}

/** Funds the account, then reads the balance again instead of assuming the funding worked. */
export async function fundAndReadBalance(account: string, deps: FundAndReadDeps): Promise<FundingOutcome> {
  const result = await deps.fund(account);
  if (result.status !== "funded" && result.status !== "already_funded") return { result, balances: null };
  const read = await (deps.readBalances ?? ((address) => fetchTestnetAccountBalances(address)))(account);
  return { result, balances: read.ok ? read.value : null };
}
