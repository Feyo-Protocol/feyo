import { Asset, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { isValidStellarPublicKey } from "./address";

export const ACCOUNT_RPC_URL = "https://soroban-testnet.stellar.org";
export function stroopsToDecimal(value: bigint): string {
  if (value < BigInt(0)) throw Error("Negative balance or liability");
  const digits = value.toString().padStart(8, "0");
  return digits.slice(0, -7) + "." + digits.slice(-7);
}
export function accountLedgerKey(address: string) {
  return xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrPublicKey() }));
}
export function trustlineLedgerKey(address: string, asset: Asset) {
  if (asset.isNative()) throw Error("Native asset has no trustline");
  return xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId: Keypair.fromPublicKey(address).xdrAccountId(), asset: asset.toTrustLineXdrObject() }));
}
export function parseRpcAccount(entry: xdr.LedgerEntryData, expected: string) {
  if (entry.type !== "account") throw Error("Wrong entry type");
  const account = entry.value;
  if (account.accountId.toXDR("base64") !== Keypair.fromPublicKey(expected).xdrPublicKey().toXDR("base64")) throw Error("Wrong account");
  if (BigInt(account.seqNum.toString()) < BigInt(0)) throw Error("Invalid sequence");
  if (account.flags & ~15) throw Error("Unsupported account flags");
  const thresholds = account.thresholds.toBytes();
  const ext = account.ext.type === "v1" ? account.ext.value : undefined;
  const sponsorship = ext?.ext.type === "v2" ? ext.ext.value : undefined;
  if (sponsorship && sponsorship.signerSponsoringIDs.length !== account.signers.length) throw Error("Malformed signer sponsorship metadata");
  const signers = [{ key: expected, type: "ed25519_public_key", weight: thresholds[0] }];
  for (const signer of account.signers) {
    const key = signer.key;
    // Other signer types require different authorization semantics. Do not invent an Ed25519 key.
    if (key.type !== "signerKeyTypeEd25519") throw Error("Unsupported RPC signer type");
    const publicKey = StrKey.encodeEd25519PublicKey(key.value.toBytes());
    if (signers.some(s => s.key === publicKey) || (signer.weight < 1 || signer.weight > 255)) throw Error("Malformed signer");
    signers.push({ key: publicKey, type: "ed25519_public_key", weight: signer.weight });
  }
  return {
    account_id: expected,
    sequence: account.seqNum.toString(),
    subentry_count: account.numSubEntries,
    num_sponsored: sponsorship?.numSponsored ?? 0,
    num_sponsoring: sponsorship?.numSponsoring ?? 0,
    thresholds: { low_threshold: thresholds[1], med_threshold: thresholds[2], high_threshold: thresholds[3] },
    flags: {
      auth_required: !!(account.flags & 1), auth_revocable: !!(account.flags & 2),
      auth_immutable: !!(account.flags & 4), auth_clawback_enabled: !!(account.flags & 8),
    },
    signers,
    balances: [{
      asset_type: "native", balance: stroopsToDecimal(BigInt(account.balance.toString())),
      buying_liabilities: stroopsToDecimal(BigInt(ext?.liabilities.buying.toString() ?? "0")),
      selling_liabilities: stroopsToDecimal(BigInt(ext?.liabilities.selling.toString() ?? "0")),
    }],
  };
}
export function parseRpcTrustline(entry: xdr.LedgerEntryData, expected: string, asset: Asset) {
  if (entry.type !== "trustline" || asset.isNative()) throw Error("Wrong trustline type");
  const line = entry.value;
  if (line.accountId.toXDR("base64") !== Keypair.fromPublicKey(expected).xdrAccountId().toXDR("base64") ||
      line.asset.toXDR("base64") !== asset.toTrustLineXdrObject().toXDR("base64")) throw Error("Wrong trustline identity");
  if (line.flags & ~7 || (line.flags & 3) === 3 || BigInt(line.balance.toString()) > BigInt(line.limit.toString())) throw Error("Malformed trustline flags or amounts");
  const liabilities = line.ext.type === "v1" ? line.ext.value.liabilities : undefined;
  return {
    asset_type: asset.getCode().length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    asset_code: asset.getCode(), asset_issuer: asset.getIssuer(),
    balance: stroopsToDecimal(BigInt(line.balance.toString())), limit: stroopsToDecimal(BigInt(line.limit.toString())),
    buying_liabilities: stroopsToDecimal(BigInt(liabilities?.buying.toString() ?? "0")),
    selling_liabilities: stroopsToDecimal(BigInt(liabilities?.selling.toString() ?? "0")),
    is_authorized: !!(line.flags & 1), is_authorized_to_maintain_liabilities: !!(line.flags & 3),
    is_clawback_enabled: !!(line.flags & 4),
  };
}

/** Read exact keys in one ledger snapshot. Does not enumerate unknown trustlines. */
export async function readRpcAccount(address: string, assets: readonly Asset[] = [], fetchImpl: typeof fetch = fetch, signal?: AbortSignal, includeMemoData = false) {
  if (!isValidStellarPublicKey(address) || assets.length > 100) throw Error("Invalid RPC account request");
  const keys = [accountLedgerKey(address), ...assets.map(asset => trustlineLedgerKey(address, asset))].map(key => key.toXDR("base64"));
  const memoKey = includeMemoData ? xdr.LedgerKey.data(new xdr.LedgerKeyData({
    accountId: Keypair.fromPublicKey(address).xdrPublicKey(), dataName: "config.memo_required",
  })).toXDR("base64") : undefined;
  if (memoKey) keys.push(memoKey);
  if (new Set(keys).size !== keys.length) throw Error("Duplicate ledger keys");
  const response = await fetchImpl(ACCOUNT_RPC_URL, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal, cache: "no-store",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLedgerEntries", params: { keys } }),
  });
  if (!response.ok) throw Error("RPC unavailable");
  const body = await response.json();
  if (body?.jsonrpc !== "2.0" || body.id !== 1 || body.error || !Number.isSafeInteger(body.result?.latestLedger) ||
      body.result.latestLedger < 1 || !Array.isArray(body.result.entries)) throw Error("Malformed RPC response");
  const entries = new Map<string, xdr.LedgerEntryData>();
  for (const item of body.result.entries) {
    if (!item || typeof item.key !== "string" || !keys.includes(item.key) || entries.has(item.key) || typeof item.xdr !== "string" ||
        !Number.isSafeInteger(item.lastModifiedLedgerSeq) || item.lastModifiedLedgerSeq < 1 || item.lastModifiedLedgerSeq > body.result.latestLedger) throw Error("Malformed ledger entry");
    const decoded = xdr.LedgerEntryData.fromXDR(item.xdr, "base64");
    if (decoded.toXDR("base64") !== item.xdr) throw Error("Noncanonical ledger entry XDR");
    entries.set(item.key, decoded);
  }
  const account = entries.get(keys[0]);
  if (!account) {
    if (entries.size) throw Error("Trustline returned without account");
    return { status: "not_found" as const, ledger: body.result.latestLedger as number };
  }
  const parsed = parseRpcAccount(account, address);
  const balances = [...parsed.balances, ...assets.flatMap((asset, i) => {
    const line = entries.get(keys[i + 1]);
    return line ? [parseRpcTrustline(line, address, asset)] : [];
  })];
  const memoData = memoKey ? entries.get(memoKey) : undefined;
  const data: Record<string, string> = {};
  if (memoData) {
    if (memoData.type !== "data" || memoData.value.accountId.toXDR("base64") !== Keypair.fromPublicKey(address).xdrPublicKey().toXDR("base64") ||
        memoData.value.dataName.toString() !== "config.memo_required") throw Error("Wrong data entry");
    data["config.memo_required"] = btoa(String.fromCharCode(...memoData.value.dataValue.toBytes()));
  }
  return { status: "found" as const, ledger: body.result.latestLedger as number,
    account: { ...parsed, balances, ...(includeMemoData ? { data } : {}) }, completePortfolio: false as const };
}

/** RPC inclusion-fee percentile is a bid estimate, not a final fee or ledger charge. */
export async function readRpcFeeStats(fetchImpl: typeof fetch, signal: AbortSignal) {
  const response = await fetchImpl(ACCOUNT_RPC_URL, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal, cache: "no-store",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getFeeStats" }),
  });
  if (!response.ok) throw Error("RPC fees unavailable");
  const body = await response.json();
  const p70 = body.result?.inclusionFee?.p70;
  if (body?.jsonrpc !== "2.0" || body.id !== 1 || body.error || typeof p70 !== "string" || !/^[1-9]\d{0,18}$/.test(p70) ||
      !Number.isSafeInteger(body.result.latestLedger) || body.result.latestLedger < 1) throw Error("Malformed RPC fees");
  return { last_ledger_base_fee: "100", fee_charged: { p70 }, latestLedger: body.result.latestLedger as number };
}
