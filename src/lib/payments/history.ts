import { MAX_STROOPS } from "./money";
import { isValidStellarDestinationAddress, isValidStellarPublicKey } from "../stellar/address";
import type { AttemptOutcome, StoredTestnetPaymentAttempt } from "../stellar/payment-attempt";
import { paymentAttemptStorageKey, readTestnetPaymentAttempt, isResolvedTestnetPaymentAttemptOutcome } from "../stellar/payment-attempt";
import type { PaymentAsset } from "./intent";

export const PAYMENT_HISTORY_VERSION = 1 as const;
export const MAX_PAYMENT_HISTORY_ENTRIES = 50;

export type PaymentHistoryOutcome = "verified" | "failed" | "expired";
export type PaymentHistoryCheck = PaymentHistoryOutcome | "mismatched" | "not_found" | "unavailable" | "malformed" | "invalid_request";

export interface PaymentHistoryEntry {
  transactionHash: string;
  source: string;
  destination: string;
  amountStroops: string;
  asset: PaymentAsset;
  operationType?: "payment" | "create_account";
  outcome: PaymentHistoryOutcome;
  ledger: number;
  finishedAt: string;
  lastCheckedAt: string;
  lastCheck: PaymentHistoryCheck;
  lastCheckedLedger?: number;
}

export type PaymentHistoryRead =
  | { status: "ok"; entries: PaymentHistoryEntry[]; skippedEntries: number }
  | { status: "corrupt"; entries: []; skippedEntries: 0 }
  | { status: "unavailable"; entries: []; skippedEntries: 0 };

export type PaymentHistoryMutation = { ok: true; entries: PaymentHistoryEntry[] } | { ok: false; message: string };
export type PaymentHistoryLock = <T>(name: string, work: () => Promise<T>) => Promise<T>;

export interface PaymentHistoryOptions {
  now?: () => Date;
  withLock?: PaymentHistoryLock;
}

export type HistoryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isoDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function validAsset(value: unknown): value is PaymentAsset {
  if (!record(value)) return false;
  if (value.type === "native") return value.code === "XLM" && Object.keys(value).every(key => key === "type" || key === "code");
  return value.type === "issued" && typeof value.code === "string" && /^[A-Za-z0-9]{1,12}$/.test(value.code) &&
    isValidStellarPublicKey(value.issuer) && Object.keys(value).every(key => key === "type" || key === "code" || key === "issuer");
}

const CHECKS: readonly PaymentHistoryCheck[] = ["verified", "failed", "expired", "mismatched", "not_found", "unavailable", "malformed", "invalid_request"];

export function isPaymentHistoryEntry(value: unknown, account: string): value is PaymentHistoryEntry {
  if (!record(value)) return false;
  const keys = Object.keys(value);
  if (!keys.every(key => ["transactionHash", "source", "destination", "amountStroops", "asset", "outcome", "ledger", "finishedAt", "lastCheckedAt", "lastCheck", "lastCheckedLedger", "operationType"].includes(key))) return false;
  return typeof value.transactionHash === "string" && /^[a-f0-9]{64}$/.test(value.transactionHash) &&
    value.source === account && isValidStellarPublicKey(value.source) &&
    typeof value.destination === "string" && isValidStellarDestinationAddress(value.destination) &&
    typeof value.amountStroops === "string" && /^[1-9]\d{0,18}$/.test(value.amountStroops) && BigInt(value.amountStroops) <= MAX_STROOPS &&
    (value.operationType === undefined || value.operationType === "payment" || value.operationType === "create_account") &&
    (value.operationType !== "create_account" || (isValidStellarPublicKey(value.destination) && record(value.asset) && value.asset.type === "native")) &&
    validAsset(value.asset) && (value.outcome === "verified" || value.outcome === "failed" || value.outcome === "expired") &&
    Number.isSafeInteger(value.ledger) && Number(value.ledger) > 0 && isoDate(value.finishedAt) && isoDate(value.lastCheckedAt) &&
    typeof value.lastCheck === "string" && CHECKS.includes(value.lastCheck as PaymentHistoryCheck) &&
    (value.lastCheckedLedger === undefined || (Number.isSafeInteger(value.lastCheckedLedger) && Number(value.lastCheckedLedger) > 0));
}

export function paymentHistoryStorageKey(account: string): string {
  return `feyo.testnet.payment-history.v${PAYMENT_HISTORY_VERSION}.${account}`;
}

export function readTestnetPaymentHistory(storage: Pick<Storage, "getItem">, account: string): PaymentHistoryRead {
  let raw: string | null;
  try { raw = storage.getItem(paymentHistoryStorageKey(account)); }
  catch { return { status: "unavailable", entries: [], skippedEntries: 0 }; }
  if (raw === null) return { status: "ok", entries: [], skippedEntries: 0 };
  if (raw.length > 200_000) return { status: "corrupt", entries: [], skippedEntries: 0 };
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return { status: "corrupt", entries: [], skippedEntries: 0 }; }
  if (!record(parsed) || parsed.version !== PAYMENT_HISTORY_VERSION || !Array.isArray(parsed.entries) ||
      Object.keys(parsed).some(key => key !== "version" && key !== "entries")) return { status: "corrupt", entries: [], skippedEntries: 0 };
  const entries: PaymentHistoryEntry[] = [];
  let skippedEntries = 0;
  const seen = new Set<string>();
  for (const candidate of parsed.entries) {
    if (!isPaymentHistoryEntry(candidate, account) || seen.has(candidate.transactionHash)) {
      skippedEntries += 1;
      continue;
    }
    seen.add(candidate.transactionHash);
    if (entries.length < MAX_PAYMENT_HISTORY_ENTRIES) entries.push(candidate);
    else skippedEntries += 1;
  }
  return { status: "ok", entries, skippedEntries };
}

function writeHistory(storage: HistoryStorage, account: string, entries: readonly PaymentHistoryEntry[]): PaymentHistoryMutation {
  try {
    const bounded = entries.slice(0, MAX_PAYMENT_HISTORY_ENTRIES);
    const json = JSON.stringify({ version: PAYMENT_HISTORY_VERSION, entries: bounded });
    storage.setItem(paymentHistoryStorageKey(account), json);
    const reread = readTestnetPaymentHistory(storage, account);
    if (reread.status !== "ok" || bounded.some(entry => !reread.entries.some(saved => saved.transactionHash === entry.transactionHash))) {
      return { ok: false, message: "Payment history could not be saved and verified in this browser. The signed attempt was kept." };
    }
    return { ok: true, entries: reread.entries };
  } catch {
    return { ok: false, message: "Browser storage could not save payment history. The signed attempt was kept." };
  }
}

async function inAccountLock<T>(account: string, options: PaymentHistoryOptions, work: () => Promise<T>): Promise<T | null> {
  const name = `feyo:testnet:submit:${account}`;
  if (options.withLock) {
    try { return await options.withLock(name, work); } catch { return null; }
  }
  if (typeof navigator === "undefined" || !navigator.locks?.request) return null;
  try { return await navigator.locks.request(name, { mode: "exclusive" }, work); } catch { return null; }
}

function completedOutcome(outcome: AttemptOutcome): outcome is AttemptOutcome & { status: "verified" | "failed" | "expired" } {
  return outcome.status === "verified" || outcome.status === "failed" || outcome.status === "expired";
}

function historyEntry(attempt: StoredTestnetPaymentAttempt, outcome: AttemptOutcome, now: Date): PaymentHistoryEntry | null {
  if (!completedOutcome(outcome) || outcome.transactionHash !== attempt.transactionHash) return null;
  const asset: PaymentAsset = attempt.version === 1
    ? { type: "native", code: "XLM" }
    : attempt.asset ?? { type: "native", code: "XLM" };
  const ledger = outcome.status === "verified" ? outcome.verification.evidence.ledger : outcome.status === "failed" ? outcome.verification.ledger : outcome.ledger;
  return {
    transactionHash: attempt.transactionHash,
    source: attempt.source,
    destination: attempt.destination,
    amountStroops: attempt.amountStroops,
    asset,
    ...(attempt.operationType === "create_account" ? { operationType: "create_account" as const } : {}),
    outcome: outcome.status,
    ledger,
    finishedAt: now.toISOString(),
    lastCheckedAt: now.toISOString(),
    lastCheck: outcome.status,
    lastCheckedLedger: ledger,
  };
}

/** Archive first, then clear the signed attempt under the same cross-tab payment lock. */
export async function archiveAndClearResolvedPaymentAttempt(
  storage: HistoryStorage,
  account: string,
  attemptId: string,
  outcome: AttemptOutcome,
  options: PaymentHistoryOptions = {},
): Promise<PaymentHistoryMutation> {
  if (!completedOutcome(outcome) || !isValidStellarPublicKey(account)) return { ok: false, message: "Only a resolved Testnet payment for this account can be archived." };
  const result = await inAccountLock(account, options, async () => {
    const current = readTestnetPaymentAttempt(storage, account);
    if (current.status !== "stored" || current.attempt.attemptId !== attemptId || current.attempt.transactionHash !== outcome.transactionHash) {
      return { ok: false as const, message: "The saved attempt changed. Refresh before clearing it." };
    }
    if (!isResolvedTestnetPaymentAttemptOutcome(current.attempt, outcome)) return { ok: false as const, message: "A fresh ledger-confirmed result for this exact saved attempt is required before clearing it." };
    const nextEntry = historyEntry(current.attempt, outcome, (options.now ?? (() => new Date()))());
    if (!nextEntry || !isPaymentHistoryEntry(nextEntry, account)) return { ok: false as const, message: "The resolved payment facts could not be validated. The signed attempt was kept." };
    const history = readTestnetPaymentHistory(storage, account);
    if (history.status === "unavailable") return { ok: false as const, message: "Browser storage is unavailable. The signed attempt was kept." };
    const saved = writeHistory(storage, account, [
      nextEntry,
      ...(history.status === "ok" ? history.entries.filter(item => item.transactionHash !== nextEntry.transactionHash) : []),
    ]);
    if (!saved.ok || !saved.entries.some(item => item.transactionHash === nextEntry.transactionHash)) return { ok: false as const, message: saved.ok ? "Payment history entry was not confirmed. The signed attempt was kept." : saved.message };
    const checkAgain = readTestnetPaymentAttempt(storage, account);
    if (checkAgain.status !== "stored" || checkAgain.attempt.attemptId !== attemptId || checkAgain.attempt.transactionHash !== nextEntry.transactionHash) {
      return { ok: false as const, message: "History was saved, but the signed attempt changed before removal. Refresh to continue." };
    }
    try {
      storage.removeItem(paymentAttemptStorageKey(account));
      if (storage.getItem(paymentAttemptStorageKey(account)) !== null) throw new Error("Attempt still present");
      return { ok: true as const, entries: saved.entries };
    } catch {
      return { ok: false as const, message: "History was saved, but the signed attempt could not be removed. You can safely retry clearing it." };
    }
  });
  if (!result) return { ok: false, message: "This browser cannot coordinate payment history changes across tabs. The signed attempt was kept." };
  return result;
}

export async function updatePaymentHistoryCheck(
  storage: HistoryStorage,
  account: string,
  hash: string,
  check: PaymentHistoryCheck,
  ledger: number | undefined,
  options: PaymentHistoryOptions = {},
): Promise<PaymentHistoryMutation> {
  const result = await inAccountLock(account, options, async () => {
    const history = readTestnetPaymentHistory(storage, account);
    if (history.status !== "ok") return { ok: false as const, message: "Payment history could not be read." };
    const current = history.entries.find(entry => entry.transactionHash === hash);
    if (!current) return { ok: false as const, message: "This payment is no longer in local history." };
    const checked: PaymentHistoryEntry = { ...current, lastCheck: check, lastCheckedAt: (options.now ?? (() => new Date()))().toISOString(), ...(ledger === undefined ? { lastCheckedLedger: undefined } : { lastCheckedLedger: ledger }) };
    return writeHistory(storage, account, history.entries.map(entry => entry.transactionHash === hash ? checked : entry));
  });
  return result ?? { ok: false, message: "This browser cannot coordinate payment history changes across tabs." };
}

export async function deletePaymentHistoryEntry(storage: HistoryStorage, account: string, hash: string, options: PaymentHistoryOptions = {}): Promise<PaymentHistoryMutation> {
  const result = await inAccountLock(account, options, async () => {
    const history = readTestnetPaymentHistory(storage, account);
    if (history.status === "unavailable") return { ok: false as const, message: "Browser storage is unavailable." };
    const entries = history.status === "ok" ? history.entries : [];
    return writeHistory(storage, account, entries.filter(entry => entry.transactionHash !== hash));
  });
  return result ?? { ok: false, message: "This browser cannot coordinate payment history changes across tabs." };
}

export async function deleteAllPaymentHistory(storage: HistoryStorage, account: string, options: PaymentHistoryOptions = {}): Promise<PaymentHistoryMutation> {
  const result = await inAccountLock(account, options, async () => {
    try {
      storage.removeItem(paymentHistoryStorageKey(account));
      if (storage.getItem(paymentHistoryStorageKey(account)) !== null) return { ok: false as const, message: "Payment history could not be deleted from this browser." };
      return { ok: true as const, entries: [] };
    } catch {
      return { ok: false as const, message: "Payment history could not be deleted from this browser." };
    }
  });
  return result ?? { ok: false, message: "This browser cannot coordinate payment history changes across tabs." };
}
