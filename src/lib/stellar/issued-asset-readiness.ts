import type { IssuedPaymentAsset } from "../payments/intent";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";
import { fetchLatestTestnetBaseReserve } from "./account-balances";
import { calculateSpendableXlm, formatStroopsAsXlm } from "./spendable-xlm";

const CODE = /^[A-Za-z0-9]{1,12}$/;

export interface IssuedAssetReadiness {
  ok: boolean;
  message: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function units(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole) * BigInt(10_000_000) + BigInt(fraction.padEnd(7, "0"));
  return amount <= BigInt("9223372036854775807") ? amount : null;
}

function fail(message: string): IssuedAssetReadiness { return { ok: false, message }; }

/** A conservative, point-in-time check. The ledger remains authoritative. */
export function assessIssuedAssetPaymentAccounts(
  sourceBody: unknown,
  destinationBody: unknown,
  source: string,
  destination: string,
  asset: IssuedPaymentAsset,
  amountStroops: string,
  feeStroops: string,
  baseReserveInStroops: string,
): IssuedAssetReadiness {
  if (!CODE.test(asset.code) || !isValidStellarPublicKey(asset.issuer) ||
    !isValidStellarPublicKey(source) || !isValidStellarPublicKey(destination) ||
    source === destination || source === asset.issuer || destination === asset.issuer) {
    return fail("This issued-asset payment needs distinct, non-issuer source and destination accounts and an exact asset code and issuer.");
  }
  if (!record(sourceBody) || sourceBody.account_id !== source || !Array.isArray(sourceBody.balances) ||
    !record(destinationBody) || destinationBody.account_id !== destination || !Array.isArray(destinationBody.balances)) {
    return fail("Horizon account data did not match the requested source and destination.");
  }
  if (!/^[1-9]\d{0,18}$/.test(amountStroops) || !/^[1-9]\d{0,18}$/.test(feeStroops)) return fail("The issued-asset amount or network fee was malformed.");
  const payment = BigInt(amountStroops);
  const fee = BigInt(feeStroops);
  if (payment <= BigInt(0) || fee < BigInt(100)) return fail("The payment amount or network fee was invalid.");

  function line(body: Record<string, unknown>) {
    return (body.balances as unknown[]).filter((entry) => record(entry) &&
      (entry.asset_type === "credit_alphanum4" || entry.asset_type === "credit_alphanum12") &&
      entry.asset_code === asset.code && entry.asset_issuer === asset.issuer);
  }
  const sourceLines = line(sourceBody);
  const destinationLines = line(destinationBody);
  if (sourceLines.length !== 1 || destinationLines.length !== 1) {
    return fail("Both accounts must have exactly one trustline for this exact asset code and issuer. Feyo cannot create trustlines.");
  }
  const sender = sourceLines[0] as Record<string, unknown>;
  const recipient = destinationLines[0] as Record<string, unknown>;
  const assetType = asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12";
  if (sender.asset_type !== assetType || recipient.asset_type !== assetType ||
    sender.is_authorized !== true || recipient.is_authorized !== true) {
    return fail("The matching trustlines are malformed or not fully authorized for this asset.");
  }
  const sourceBalance = units(sender.balance);
  const sourceSelling = sender.selling_liabilities === undefined ? BigInt(0) : units(sender.selling_liabilities);
  const destinationBalance = units(recipient.balance);
  const destinationBuying = recipient.buying_liabilities === undefined ? BigInt(0) : units(recipient.buying_liabilities);
  const destinationLimit = units(recipient.limit);
  const nativeLines = (sourceBody.balances as unknown[]).filter((entry) => record(entry) && entry.asset_type === "native");
  const sourceXlm = nativeLines.length === 1 && record(nativeLines[0])
    ? calculateSpendableXlm({
      balance: nativeLines[0].balance,
      sellingLiabilities: nativeLines[0].selling_liabilities,
      subentryCount: sourceBody.subentry_count,
      numSponsoring: sourceBody.num_sponsoring,
      numSponsored: sourceBody.num_sponsored,
      baseReserveInStroops,
    })
    : null;
  if (sourceBalance === null || sourceSelling === null || destinationBalance === null ||
    destinationBuying === null || destinationLimit === null || sourceXlm === null) {
    return fail("Horizon returned an invalid trustline balance, limit, liability, or native XLM balance.");
  }
  if (sourceBalance - sourceSelling < payment) return fail("The source does not have enough available issued asset after selling liabilities.");
  if (destinationLimit - destinationBalance - destinationBuying < payment) return fail("The destination trustline has insufficient available capacity.");
  if (sourceXlm.spendableStroops < fee) {
    return fail(`The source has ${formatStroopsAsXlm(sourceXlm.spendableStroops)} spendable XLM after its minimum reserve and offer liabilities, which does not cover the ${formatStroopsAsXlm(fee)} XLM maximum fee bid.`);
  }
  return { ok: true, message: `Both exact trustlines, available asset balance, destination capacity and ${formatStroopsAsXlm(sourceXlm.spendableStroops)} spendable XLM were observed on Testnet. Conditions can change before submission.` };
}

/** Rechecks the same accounts before broadcasting a signed issued-asset envelope. */
export async function recheckIssuedAssetPaymentAccounts(
  source: string,
  destination: string,
  asset: IssuedPaymentAsset,
  amountStroops: string,
  feeStroops: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<IssuedAssetReadiness> {
  if (signal?.aborted) return fail("Issued-asset account recheck was cancelled; no envelope was submitted.");
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let settleCancelled: (() => void) | undefined;
  try {
    const work = (async () => {
      const [sourceResponse, destinationResponse] = await Promise.all([source, destination].map((address) =>
        fetchImpl(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${encodeURIComponent(address)}`, {
          method: "GET", headers: { Accept: "application/json" }, signal: controller.signal,
        })));
      if (!sourceResponse.ok || !destinationResponse.ok) return fail("Could not refresh both Testnet accounts; no envelope was submitted.");
      const [sourceBody, destinationBody] = await Promise.all([sourceResponse.json(), destinationResponse.json()]);
      if (controller.signal.aborted) return fail("Issued-asset account recheck was cancelled; no envelope was submitted.");
      const reserve = await fetchLatestTestnetBaseReserve({ fetchImpl, signal: controller.signal, timeoutMs: 5_000 });
      if (!reserve.ok) return fail(`${reserve.error.message} No envelope was submitted.`);
      return assessIssuedAssetPaymentAccounts(sourceBody, destinationBody, source, destination, asset, amountStroops, feeStroops, reserve.value.baseReserveInStroops);
    })();
    const deadline = new Promise<IssuedAssetReadiness>((resolve) => {
      timeout = setTimeout(() => { cancel(); resolve(fail("Issued-asset account recheck timed out; no envelope was submitted.")); }, 5_000);
    });
    const cancelled = new Promise<IssuedAssetReadiness>((resolve) => {
      settleCancelled = () => resolve(fail("Issued-asset account recheck was cancelled; no envelope was submitted."));
      signal?.addEventListener("abort", settleCancelled, { once: true });
    });
    return await Promise.race([work, deadline, cancelled]);
  } catch {
    return fail("Could not confirm issued-asset trustlines and balances before submission; no envelope was submitted.");
  } finally {
    if (timeout) clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
    if (settleCancelled) signal?.removeEventListener("abort", settleCancelled);
    controller.abort();
  }
}
