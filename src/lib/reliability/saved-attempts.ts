import {
  claimAttemptStorageKey,
  extendedAttemptStorageKey,
  pathAttemptStorageKey,
  paymentAttemptStorageKey,
  paymentBatchAttemptStorageKey,
  smartWalletAttemptStorageKey,
} from "../stellar/attempt-keys";

/**
 * Checks browser storage for any saved Testnet payment attempt without exposing
 * or logging addresses, hashes, or XDR payloads.
 */

export const SAVED_ATTEMPT_KEY_PREFIXES = [
  paymentAttemptStorageKey(""),
  claimAttemptStorageKey(""),
  paymentBatchAttemptStorageKey(""),
  pathAttemptStorageKey(""),
  extendedAttemptStorageKey(""),
  smartWalletAttemptStorageKey(""),
] as const;

export interface SavedAttemptCheck {
  hasSavedAttempt: boolean;
  unreadable: boolean;
}

export function isSavedAttemptStorageKey(key: string): boolean {
  return SAVED_ATTEMPT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix) && key.length > prefix.length);
}

/**
 * Returns only whether any saved attempt key exists. Storage errors fail closed
 * (`unreadable: true`) so error screens can still warn the user before retrying.
 */
export function detectSavedTestnetAttempt(
  storage?: Pick<Storage, "length" | "key"> | null,
): SavedAttemptCheck {
  let target: Pick<Storage, "length" | "key"> | null | undefined = storage;
  if (target === undefined) {
    try {
      target = typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
    } catch {
      return { hasSavedAttempt: false, unreadable: true };
    }
  }
  if (!target) {
    return { hasSavedAttempt: false, unreadable: false };
  }
  try {
    for (let i = 0; i < target.length; i += 1) {
      const key = target.key(i);
      if (typeof key === "string" && isSavedAttemptStorageKey(key)) {
        return { hasSavedAttempt: true, unreadable: false };
      }
    }
    return { hasSavedAttempt: false, unreadable: false };
  } catch {
    return { hasSavedAttempt: false, unreadable: true };
  }
}
