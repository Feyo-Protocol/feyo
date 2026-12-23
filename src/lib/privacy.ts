import { contactKey } from "./payments/contacts";
import { COUNTER_STORAGE_KEY } from "./payments/counter";
import { groupKey, saveRecipients, validStoredGroups } from "./payments/recipient-groups";
import { watchedAccountsKey } from "./stellar/watched-accounts";
import { TESTNET_RESET_STORAGE_KEY } from "./stellar/testnet-reset";
import { THEME_STORAGE_KEY } from "./theme";

export const HIDE_BALANCES_STORAGE_KEY = "feyo.privacy.hide-balances.v1";
export const PRIVACY_SETTINGS_CHANGED = "feyo:privacy-settings-changed";
export const PRIVACY_STORAGE_CHANGED = "feyo:privacy-storage-changed";

export type PrivacyStorageCategoryId =
  | "contacts"
  | "groups"
  | "history"
  | "templates"
  | "reminders"
  | "attempts"
  | "passkey-wallet"
  | "contract-tokens"
  | "sent-requests"
  | "bill-splits"
  | "sales-counter"
  | "watched-accounts"
  | "transaction-labels"
  | "refundable-sent"
  | "preferences"
  | "unclassified";

export interface PrivacyStorageCategoryDefinition {
  id: PrivacyStorageCategoryId;
  label: string;
  description: string;
  prefixes: readonly string[];
  protected?: boolean;
}

export const PRIVACY_STORAGE_CATEGORIES: readonly PrivacyStorageCategoryDefinition[] = [
  { id: "contacts", label: "Saved contacts", description: "Recipient labels and public addresses saved in this browser.", prefixes: [contactKey] },
  { id: "groups", label: "Recipient groups", description: "Named groups of saved recipient addresses.", prefixes: [groupKey] },
  { id: "history", label: "Finished payment history", description: "Local public ledger facts for completed payments. This is not proof by itself.", prefixes: ["feyo.testnet.payment-history.v"] },
  { id: "templates", label: "Payment templates", description: "Saved recipient, exact amount and asset details used to fill a draft form.", prefixes: ["feyo.testnet.templates.v1"] },
  { id: "reminders", label: "Payment reminders", description: "Local schedule reminders. They never create or send payments.", prefixes: ["feyo.testnet.payment-reminders.v1"] },
  { id: "attempts", label: "Saved transaction attempts", description: "Signed envelopes or other unresolved payment authorizations. Resolve these in their payment tool; this page never deletes attempts.", prefixes: [
    "feyo.testnet.claim-attempt.v1.",
    "feyo.testnet.payment-attempt.v1.",
    "feyo.testnet.payment-attempt.v4.",
    "feyo.testnet.path-attempt.v3.",
    "feyo.testnet.extended-attempt.v5.",
    "feyo.testnet.smart-wallet-attempt.v1.",
    "feyo.testnet.trustline-attempt.v1.",
    "feyo.testnet.refundable-attempt.v1.",
  ], protected: true },
  { id: "passkey-wallet", label: "Passkey wallet setup", description: "Public passkey and deployment metadata saved by this browser.", prefixes: ["feyo.testnet.passkey-wallet.v1"] },
  { id: "contract-tokens", label: "Saved contract tokens", description: "Testnet contract addresses saved for read-only balance checks.", prefixes: ["feyo.testnet.contract-tokens.v1"] },
  { id: "sent-requests", label: "Sent payment requests", description: "Requests you created, with their recipient, exact amount and optional expiry. Deleting them does not cancel a link someone already has.", prefixes: ["feyo.testnet.sent-requests.v1"] },
  { id: "bill-splits", label: "Bill splits", description: "Split titles, names, shares and the payments you confirmed for them.", prefixes: ["feyo.testnet.bill-splits.v1"] },
  { id: "sales-counter", label: "Sales counter", description: "Counter setup and the sales recorded on this device, with their amounts and matched payments. Export the daily summary first if you need it.", prefixes: [COUNTER_STORAGE_KEY] },
  { id: "watched-accounts", label: "Watched accounts", description: "View-only public addresses, their names and the last balance snapshot.", prefixes: [watchedAccountsKey, "feyo.testnet.watch-snapshot.v1"] },
  { id: "transaction-labels", label: "Transaction labels and notes", description: "Private labels and notes you added to account movements. They exist only in this browser and are not on the ledger.", prefixes: ["feyo.testnet.transaction-labels.v1."] },
  { id: "refundable-sent", label: "Sent refundable payments", description: "Local records of claimable balances you created so you can see waiting, claimed, or ready-to-take-back status.", prefixes: ["feyo.testnet.refundable-sent.v1."] },
  { id: "preferences", label: "Workspace preferences", description: "Theme, getting-started checklist, Testnet reset observation and privacy display choices. Deleting these restores default display settings.", prefixes: [THEME_STORAGE_KEY, "feyo.checklist.hidden", HIDE_BALANCES_STORAGE_KEY, TESTNET_RESET_STORAGE_KEY] },
];

export type PrivacyStorageRead = Pick<Storage, "getItem" | "key" | "length">;
export type PrivacyStorageWrite = PrivacyStorageRead & Pick<Storage, "removeItem" | "setItem">;
export type PrivacyLocks = {
  request<T>(name: string, options: { mode: "exclusive" }, callback: () => T | Promise<T>): Promise<T>;
};

export interface PrivacyStorageCategory extends PrivacyStorageCategoryDefinition {
  count: number;
  keyCount: number;
  available: boolean;
}

export interface PrivacyStorageSnapshot {
  available: boolean;
  categories: PrivacyStorageCategory[];
}

function categoryForKey(key: string): PrivacyStorageCategoryDefinition | undefined {
  return PRIVACY_STORAGE_CATEGORIES.find(category => category.prefixes.some(prefix => key.startsWith(prefix)));
}

function dataCount(category: PrivacyStorageCategoryDefinition, keys: readonly string[], storage: PrivacyStorageRead): number {
  if (keys.length === 0) return 0;
  // The balance snapshot belongs to the watched list; count accounts, not storage keys.
  if (category.id === "watched-accounts") keys = [keys.find(key => key === watchedAccountsKey) ?? keys[0]];
  if (keys.length > 1 || category.id === "attempts" || category.id === "passkey-wallet" || category.id === "preferences") return keys.length;
  const raw = storage.getItem(keys[0]);
  if (raw === null) return 0;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (category.id === "contacts" && isRecord(parsed) && Array.isArray(parsed.contacts)) return parsed.contacts.length;
    if (category.id === "groups" && isRecord(parsed) && Array.isArray(parsed.groups)) return parsed.groups.length;
    if (category.id === "templates" && isRecord(parsed) && Array.isArray(parsed.templates)) return parsed.templates.length;
    if (category.id === "reminders" && isRecord(parsed) && Array.isArray(parsed.reminders)) return parsed.reminders.length;
    if (category.id === "history" && isRecord(parsed) && Array.isArray(parsed.entries)) return parsed.entries.length;
    if (category.id === "sent-requests" && isRecord(parsed) && Array.isArray(parsed.requests)) return parsed.requests.length;
    if (category.id === "bill-splits" && isRecord(parsed) && Array.isArray(parsed.splits)) return parsed.splits.length;
    // The setup counts too, so it can be deleted before any sale exists.
    if (category.id === "sales-counter" && isRecord(parsed) && Array.isArray(parsed.sales)) return parsed.sales.length + (parsed.config ? 1 : 0);
    if (category.id === "transaction-labels" && isRecord(parsed) && isRecord(parsed.assignments)) return Object.keys(parsed.assignments).length;
    if ((category.id === "contract-tokens" || category.id === "watched-accounts") && Array.isArray(parsed)) return parsed.length;
  } catch { /* A damaged record still counts as saved data. */ }
  return 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readPrivacyStorageSnapshot(storage: PrivacyStorageRead | null): PrivacyStorageSnapshot {
  if (!storage) return { available: false, categories: PRIVACY_STORAGE_CATEGORIES.map(category => ({ ...category, count: 0, keyCount: 0, available: false })) };
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith("feyo.")) keys.push(key);
    }
    const categorized = new Map<PrivacyStorageCategoryId, string[]>();
    const definitions = [...PRIVACY_STORAGE_CATEGORIES];
    for (const key of keys) {
      const known = categoryForKey(key);
      const category = known ?? {
        id: "unclassified" as const,
        label: "Unclassified Feyo data",
        description: "A Feyo storage key has not been assigned to a category. It is kept until its purpose is reviewed.",
        prefixes: [],
        protected: true,
      };
      if (!known && !categorized.has("unclassified")) definitions.push(category);
      const values = categorized.get(category.id) ?? [];
      values.push(key);
      categorized.set(category.id, values);
    }
    return {
      available: true,
      categories: definitions.map(category => {
        const matches = categorized.get(category.id) ?? [];
        return { ...category, keyCount: matches.length, count: dataCount(category, matches, storage), available: true };
      }),
    };
  } catch {
    return { available: false, categories: PRIVACY_STORAGE_CATEGORIES.map(category => ({ ...category, count: 0, keyCount: 0, available: false })) };
  }
}

export function readHideBalances(storage: Pick<Storage, "getItem"> | null): boolean {
  try { return storage?.getItem(HIDE_BALANCES_STORAGE_KEY) === "hidden"; } catch { return false; }
}

export function saveHideBalances(storage: Pick<Storage, "setItem"> | null, hidden: boolean): boolean {
  try {
    if (!storage) return false;
    storage.setItem(HIDE_BALANCES_STORAGE_KEY, hidden ? "hidden" : "shown");
    return true;
  } catch { return false; }
}

function keysForCategory(storage: PrivacyStorageRead, category: PrivacyStorageCategoryDefinition): string[] {
  const result: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && category.prefixes.some(prefix => key.startsWith(prefix))) result.push(key);
  }
  return result.sort();
}

function accountForHistoryKey(key: string): string | null {
  const prefix = "feyo.testnet.payment-history.v";
  if (!key.startsWith(prefix)) return null;
  const account = key.slice(key.lastIndexOf(".") + 1);
  return /^[G][A-Z2-7]{55}$/.test(account) ? account : null;
}

export type PrivacyDeleteResult = { ok: true; removedKeys: number } | { ok: false; message: string };

/** Delete ordinary saved data under the same backup and per-account locks used by restore/payment history. */
export async function deletePrivacyCategory(
  storage: PrivacyStorageWrite,
  categoryId: PrivacyStorageCategoryId,
  locks: PrivacyLocks | null,
): Promise<PrivacyDeleteResult> {
  const category = PRIVACY_STORAGE_CATEGORIES.find(item => item.id === categoryId);
  if (!category || category.protected) return { ok: false, message: "Saved or unclassified transaction data is protected. Resolve saved attempts in their payment tool; this page cannot remove them." };
  if (!locks?.request) return { ok: false, message: "This browser cannot coordinate safe local-data changes across tabs. Nothing was deleted." };

  try {
    const original = keysForCategory(storage, category);
    if (original.length === 0) return { ok: true, removedKeys: 0 };
    const originalValues = new Map(original.map(key => [key, storage.getItem(key)]));
    const accounts = [...new Set(original.map(accountForHistoryKey).filter((value): value is string => value !== null))].sort();
    const removeUnderLocks = async (index: number): Promise<PrivacyDeleteResult> => {
      if (index < accounts.length) return locks.request(`feyo:testnet:submit:${accounts[index]}`, { mode: "exclusive" }, () => removeUnderLocks(index + 1));
      const current = keysForCategory(storage, category);
      if (current.length !== original.length || current.some(key => !originalValues.has(key) || storage.getItem(key) !== originalValues.get(key))) {
        return { ok: false, message: "Saved data changed in another tab. Refresh this page before deleting it." };
      }
      if (category.id === "contacts") {
        const groups = storage.getItem(groupKey);
        if (groups !== null && !validStoredGroups(groups)) return { ok: false, message: "Recipient groups could not be safely updated. Delete or repair those groups first; contacts were kept." };
        saveRecipients(storage, []);
      }
      let removedKeys = 0;
      try {
        for (const key of current) {
          storage.removeItem(key);
          if (storage.getItem(key) !== null) throw Error("Storage removal was not confirmed");
          removedKeys += 1;
        }
      } catch {
        return { ok: false, message: "The browser could not confirm deletion. Refresh the list and check the remaining saved data." };
      }
      return { ok: true, removedKeys };
    };
    return await locks.request("feyo:testnet:backup", { mode: "exclusive" }, () => removeUnderLocks(0));
  } catch {
    return { ok: false, message: "Safe deletion could not be confirmed. Saved data was left in place where possible." };
  }
}
