import type { StellarAssetBalance } from "./account-balances";

/** Exact Testnet portfolio arithmetic. Asset identity includes type and issuer. */
export type WatchBalance = { asset: string; current: string; change: string };
const SCALE = BigInt(10_000_000);

function toStroops(value: string): bigint {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(value) || value.length > 40) {
    throw new Error("Invalid Stellar balance");
  }
  const [whole, fractional = ""] = value.split(".");
  return BigInt(whole) * SCALE + BigInt(fractional.padEnd(7, "0"));
}
function decimal(value: bigint): string {
  const sign = value < BigInt(0) ? "-" : "";
  const amount = value < BigInt(0) ? -value : value;
  const fractional = (amount % SCALE).toString().padStart(7, "0").replace(/0+$/, "");
  return sign + (amount / SCALE).toString() + (fractional ? `.${fractional}` : "");
}
function key(balance: StellarAssetBalance): string {
  return balance.kind === "native" ? "native:XLM" : `${balance.assetType}:${balance.code}:${balance.issuer}`;
}
function sums(accounts: readonly (readonly StellarAssetBalance[])[]): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  for (const balances of accounts) {
    for (const balance of balances) {
      const asset = key(balance);
      totals.set(asset, (totals.get(asset) ?? BigInt(0)) + toStroops(balance.balance));
    }
  }
  return totals;
}

/** Includes assets removed since the previous snapshot, with negative change. */
export function compareWatchBalances(current: readonly (readonly StellarAssetBalance[])[], previous: readonly (readonly StellarAssetBalance[])[]): WatchBalance[] {
  const now = sums(current), before = sums(previous);
  return [...new Set([...now.keys(), ...before.keys()])].sort().map((asset) => ({
    asset,
    current: decimal(now.get(asset) ?? BigInt(0)),
    change: decimal((now.get(asset) ?? BigInt(0)) - (before.get(asset) ?? BigInt(0))),
  }));
}
