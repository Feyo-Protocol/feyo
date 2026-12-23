import { isValidStellarPublicKey } from "./address";

export const watchedAccountsKey = "feyo.testnet.watched-accounts.v1";
export type WatchedAccount = { address: string; name: string };
export function validWatchedAccounts(raw: string): boolean {
  if (raw.length > 4096) return false;
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data) || data.length > 10) return false;
    const seen = new Set<string>();
    for (const entry of data) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
      const item = entry as Record<string, unknown>;
      if (Object.keys(item).sort().join(",") !== "address,name" ||
          !isValidStellarPublicKey(item.address) || typeof item.name !== "string" ||
          !item.name.trim() || item.name.length > 80 || /[\u0000-\u001f\u007f]/.test(item.name)) return false;
      if (seen.has(item.address)) return false;
      seen.add(item.address);
    }
    return true;
  } catch { return false; }
}
