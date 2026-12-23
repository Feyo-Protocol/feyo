import { watchedAccountsKey, validWatchedAccounts } from "./stellar/watched-accounts";
import { readSmartWalletDeploymentAttempt } from "./stellar/smart-wallet";
import { contactKey, validContacts } from "./payments/contacts";
import { labelStorageKey, validLabelStore } from "./payments/transaction-labels";
import { groupKey, validStoredGroups } from "./payments/recipient-groups";
import { isValidStellarPublicKey } from "./stellar/address";
import { smartWalletAttemptStorageKey, extendedAttemptStorageKey, paymentAttemptStorageKey, paymentBatchAttemptStorageKey, pathAttemptStorageKey, testnetAttemptStorageKeys, hasOtherTestnetAttempt } from "./stellar/attempt-keys";
import { readTestnetPaymentAttempt } from "./stellar/payment-attempt";
import { readTestnetPaymentBatchAttempt } from "./payments/batch";
import { readPathAttempt } from "./stellar/path-attempt";
import { readExtendedAttempt } from "./stellar/extended-payment";
import { readClaimAttempt } from "./stellar/claim-attempt";

const iterations = 600_000;
const maxFile = 5_000_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const aad = encoder.encode("Feyo Testnet backup v1; PBKDF2-SHA256; AES-256-GCM");
type RecordMap = Record<string, string>;
type ReadStorage = Pick<Storage, "getItem" | "key" | "length">;
type WriteStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type BackupEntry = { key: string; value: string; previous: string | null; action: "add" | "replace" | "keep" | "blocked" };
export type RestorePlan = { entries: BackupEntry[]; skipped: number };

function accountFor(key: string): string | null {
  const address = key.slice(key.lastIndexOf(".") + 1);
  return isValidStellarPublicKey(address) &&
    testnetAttemptStorageKeys(address).includes(key) ? address : null;
}

function validated(key: string, raw: string): boolean {
  try {
    if (key === contactKey) {
      if (raw.length > 20_000) return false;
      const data = JSON.parse(raw);
      return data?.version === 1 && validContacts(data.contacts);
    }
    if (key === groupKey) return validStoredGroups(raw);
    if (key.startsWith("feyo.testnet.transaction-labels.v1.")) {
      const owner = key.slice("feyo.testnet.transaction-labels.v1.".length);
      return isValidStellarPublicKey(owner) && key === labelStorageKey(owner) &&
        raw.length <= 2_000_000 && validLabelStore(JSON.parse(raw));
    }
    if (key === watchedAccountsKey) return validWatchedAccounts(raw);
    const account = accountFor(key);
    if (!account) return false;
    const storage = { getItem: (requested: string) => requested === key ? raw : null };
    if (key === paymentAttemptStorageKey(account)) return readTestnetPaymentAttempt(storage, account).status === "stored";
    if (key === paymentBatchAttemptStorageKey(account)) return readTestnetPaymentBatchAttempt(storage, account).status === "stored";
    if (key === pathAttemptStorageKey(account)) return readPathAttempt(storage, account).status === "stored";
    if (key === smartWalletAttemptStorageKey(account)) return readSmartWalletDeploymentAttempt(storage, account).status === "stored";
    if (key === extendedAttemptStorageKey(account)) return readExtendedAttempt(storage, account).status === "stored";
    const claim = readClaimAttempt(storage, account);
    return claim.ok && claim.value !== null;
  } catch { return false; }
}
function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function unbase64(value: unknown): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || value.length > maxFile || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw Error("Invalid backup encoding");
  const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
  if (base64(bytes) !== value) throw Error("Invalid backup encoding");
  return bytes;
}
async function keyFor(password: string, salt: Uint8Array<ArrayBuffer>) {
  if (!password || password.length > 1024) throw Error("Enter a password");
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function exportBackup(storage: ReadStorage, password: string): Promise<string> {
  const records: RecordMap = Object.create(null);
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key || (key !== contactKey && key !== groupKey && key !== watchedAccountsKey && !key.startsWith("feyo.testnet.transaction-labels.v1.") && !accountFor(key))) continue;
    const raw = storage.getItem(key);
    if (raw === null || !validated(key, raw)) throw Error("A local record is invalid; resolve it before exporting.");
    records[key] = raw;
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify({ version: 1, records }));
  if (plaintext.length > 3_000_000) throw Error("Backup too large");
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, await keyFor(password, salt), plaintext);
  return JSON.stringify({ version: 1, salt: base64(salt), nonce: base64(nonce), ciphertext: base64(new Uint8Array(cipher)) });
}
export async function previewRestore(file: string, password: string, storage: Pick<Storage, "getItem">): Promise<RestorePlan> {
  if (file.length > maxFile) throw Error("Backup too large");
  const envelope = JSON.parse(file);
  if (envelope?.version !== 1 || Object.keys(envelope).length !== 4) throw Error("Unsupported backup format");
  const salt = unbase64(envelope.salt), nonce = unbase64(envelope.nonce), ciphertext = unbase64(envelope.ciphertext);
  if (salt.length !== 16 || nonce.length !== 12 || ciphertext.length < 16) throw Error("Invalid backup format");
  const content = JSON.parse(decoder.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, await keyFor(password, salt), ciphertext)));
  if (content?.version !== 1 || !content.records || typeof content.records !== "object" || Array.isArray(content.records)) throw Error("Unsupported data format");
  const entries: BackupEntry[] = [];
  let skipped = 0;
  const accounts = new Map<string, number>();
  for (const key of Object.keys(content.records)) {
    const source = accountFor(key);
    if (source) accounts.set(source, (accounts.get(source) ?? 0) + 1);
  }
  for (const [key, raw] of Object.entries(content.records)) {
    if (typeof raw !== "string" || !validated(key, raw)) { skipped++; continue; }
    const previous = storage.getItem(key);
    const account = accountFor(key);
    const blocked = !!account && ((previous !== null && previous !== raw) || hasOtherTestnetAttempt(storage, account, key) || (accounts.get(account) ?? 0) > 1);
    entries.push({ key, value: raw, previous, action: blocked ? "blocked" : previous === raw ? "keep" : previous === null ? "add" : "replace" });
  }
  return { entries, skipped };
}

/** Recheck the preview under the same per-account locks used by payment and claim submission. */
export async function applyRestore(plan: RestorePlan, storage: WriteStorage, locks: LockManager): Promise<number> {
  const changes = plan.entries.filter(e => e.action === "add" || e.action === "replace");
  const sources = [...new Set(changes.map(e => accountFor(e.key)).filter((a): a is string => a !== null))].sort();
  const write = () => {
    for (const entry of changes) {
      if (!validated(entry.key, entry.value) || storage.getItem(entry.key) !== entry.previous) throw Error("Local data changed; preview again.");
      const source = accountFor(entry.key);
      if (source && (entry.previous !== null || hasOtherTestnetAttempt(storage, source, entry.key))) throw Error("An unresolved transaction already exists.");
    }
    const written: BackupEntry[] = [];
    try {
      for (const entry of changes) {
        written.push(entry);
        storage.setItem(entry.key, entry.value);
        if (storage.getItem(entry.key) !== entry.value) throw Error("Storage write failed");
      }
    } catch (error) {
      for (const entry of written.reverse()) {
        if (entry.previous === null) storage.removeItem(entry.key);
        else storage.setItem(entry.key, entry.previous);
      }
      throw error;
    }
    return changes.length;
  };
  const lockNext = async (index: number): Promise<number> => index === sources.length ? write() :
    locks.request("feyo:testnet:submit:" + sources[index], { mode: "exclusive" }, () => lockNext(index + 1));
  if (!locks?.request) throw Error("This browser cannot safely coordinate restore.");
  return locks.request("feyo:testnet:backup", { mode: "exclusive" }, () => lockNext(0));
}
