import { parsePaymentAmount } from "../payments/money";
import { readTestAnchorMetadata, TEST_ANCHOR_ORIGIN } from "./sep10";

export interface AnchorAssetInfo {
  asset: string;
  depositEnabled: boolean;
  withdrawalEnabled: boolean;
  depositMin?: string;
  depositMax?: string;
  withdrawalMin?: string;
  withdrawalMax?: string;
  depositFee?: string;
  withdrawalFee?: string;
}
export type AnchorInfoResult = { ok: true; assets: AnchorAssetInfo[] } |
  { ok: false; message: string };
type Dict = Record<string, unknown>;
function record(x: unknown): x is Dict { return !!x && typeof x === "object" && !Array.isArray(x); }
function bounds(raw: unknown): { min?: string; max?: string; fee?: string } | null {
  if (!record(raw)) return null;
  const result: { min?: string; max?: string; fee?: string } = {};
  for (const [key, field] of [["min_amount","min"],["max_amount","max"],["fee_fixed","fee"]] as const) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== "number" && typeof raw[key] !== "string") return null;
      const text = String(raw[key]);
      // SEP-24 permits a zero fixed fee; minimum/maximum values remain positive.
      if (field === "fee" && /^0(?:\.0{1,7})?$/.test(text)) {
        result[field] = "0";
        continue;
      }
      const amount = parsePaymentAmount(text);
      if (!amount.ok) return null;
      result[field] = amount.value.value;
    }
  }
  return result;
}
/** Read-only SEP-24 /info for the allowlisted test anchor, no token required. */
export async function readTestAnchorInfo(fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<AnchorInfoResult> {
  const endpoints = await readTestAnchorMetadata(fetchImpl, signal);
  if (!endpoints || new URL(endpoints.transferServer).origin !== TEST_ANCHOR_ORIGIN)
    return { ok:false, message:"Could not validate the test anchor's SEP-24 URL." };
  try {
    const url = endpoints.transferServer.replace(/\/$/, "") + "/info";
    const response = await fetchImpl(url, {
      method:"GET", redirect:"error", credentials:"omit", cache:"no-store", signal,
    });
    if (!response.ok) throw Error();
    const raw: unknown = await response.json();
    if (!record(raw) || !record(raw.deposit) || !record(raw.withdraw) ||
      JSON.stringify(raw).length > 100_000) throw Error();
    const codes = new Set([...Object.keys(raw.deposit), ...Object.keys(raw.withdraw)]);
    if (codes.size > 40) throw Error();
    const assets: AnchorAssetInfo[] = [];
    for (const code of codes) {
      if (!/^[a-zA-Z0-9]{1,12}$/.test(code)) throw Error();
      const deposit = raw.deposit[code], withdraw = raw.withdraw[code];
      if ((deposit !== undefined && !record(deposit)) ||
        (withdraw !== undefined && !record(withdraw))) throw Error();
      const d = deposit === undefined ? null : bounds(deposit);
      const w = withdraw === undefined ? null : bounds(withdraw);
      if ((deposit && !d) || (withdraw && !w)) throw Error();
      assets.push({
        asset: code,
        depositEnabled: record(deposit) && deposit.enabled === true,
        withdrawalEnabled: record(withdraw) && withdraw.enabled === true,
        ...(d?.min === undefined ? {} : { depositMin: d.min }),
        ...(d?.max === undefined ? {} : { depositMax: d.max }),
        ...(d?.fee === undefined ? {} : { depositFee: d.fee }),
        ...(w?.min === undefined ? {} : { withdrawalMin: w.min }),
        ...(w?.max === undefined ? {} : { withdrawalMax: w.max }),
        ...(w?.fee === undefined ? {} : { withdrawalFee: w.fee }),
      });
    }
    return {ok:true,assets};
  } catch {
    return {ok:false,message:"Could not read or validate the test anchor SEP-24 information."};
  }
}
