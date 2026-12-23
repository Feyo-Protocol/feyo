import { readFile } from "node:fs/promises";
import { isValidStellarPublicKey } from "../../src/lib/stellar/address";

const MAX_ACCOUNTS = 100;

/** Settings file format: { "accounts": ["G...", "G..."] }. */
export async function loadAccounts(settingsFile: string | undefined, legacyAccount: string | undefined): Promise<string[]> {
  let accounts: unknown;
  if (settingsFile) {
    const text = await readFile(settingsFile, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error("Account settings file is not valid JSON.", { cause: error });
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) ||
      !("accounts" in parsed) || !Array.isArray(parsed.accounts)) {
      throw new Error('Account settings must be a JSON object with an "accounts" array.');
    }
    accounts = parsed.accounts;
  } else {
    accounts = legacyAccount ? [legacyAccount] : [];
  }

  if (!Array.isArray(accounts) || accounts.length === 0 || accounts.length > MAX_ACCOUNTS) {
    throw new Error(`Configure between 1 and ${MAX_ACCOUNTS} watcher accounts.`);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const account of accounts) {
    if (typeof account !== "string" || !isValidStellarPublicKey(account)) {
      throw new Error("Every configured watcher account must be a valid Stellar G... public key.");
    }
    if (seen.has(account)) throw new Error("Account settings contain a duplicate account.");
    seen.add(account);
    result.push(account);
  }
  if (settingsFile && legacyAccount && !seen.has(legacyAccount)) {
    throw new Error("When migrating a legacy state file, include FEYO_ACCOUNT in the accounts settings file.");
  }
  return result;
}

export interface SharedRateLimiterOptions {
  minimumIntervalMs: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

/** Serializes reads through one limiter shared by every watched account. */
export function createSharedRateLimiter(options: SharedRateLimiterOptions): <T>(request: () => Promise<T>) => Promise<T> {
  if (!Number.isFinite(options.minimumIntervalMs) || options.minimumIntervalMs < 0) {
    throw new Error("Rate-limit interval must be a finite non-negative number.");
  }
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((milliseconds: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  let nextRequestAt = 0;
  let tail = Promise.resolve();

  return async <T>(request: () => Promise<T>): Promise<T> => {
    const predecessor = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await predecessor;
    try {
      const delay = Math.max(0, nextRequestAt - now());
      if (delay > 0) await sleep(delay);
      nextRequestAt = now() + options.minimumIntervalMs;
      return await request();
    } finally {
      release();
    }
  };
}
