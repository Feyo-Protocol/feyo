import { FeeBumpTransaction, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET_PASSPHRASE } from "./network";

/** XDR is never sent to a server, stored, signed or submitted by this module. */
export const MAX_INSPECT_XDR_LENGTH = 100_000;
export type InspectorNetwork = "testnet" | "mainnet";
export type RiskLevel = "warning" | "critical";
export interface InspectionRisk { level: RiskLevel; message: string; operation?: number }
export interface InspectedOperation { index: number; type: string; explanation: string; source: string; fields: { name: string; value: string }[] }
export interface TransactionInspection {
  networkChoice: InspectorNetwork;
  source: string;
  sequence: string;
  feeStroops: string;
  hash: string;
  memo: string;
  timeBounds: string;
  signatures: number;
  feeBump: null | { feeSource: string; outerFeeStroops: string; outerSignatures: number };
  operations: InspectedOperation[];
  risks: InspectionRisk[];
}
export type InspectionResult = { ok: true; value: TransactionInspection } | { ok: false; message: string };

export const CLASSIC_OPERATION_DESCRIPTIONS: Readonly<Record<string, string>> = {
  createAccount: "Create a new Stellar account and fund its initial XLM balance.",
  payment: "Transfer an asset from the operation source to the destination.",
  pathPaymentStrictReceive: "Exchange through a payment path to deliver an exact receiving amount.",
  manageSellOffer: "Place, change or remove an order to sell an asset on the Stellar DEX.",
  createPassiveSellOffer: "Place a passive sell order on the Stellar DEX.",
  setOptions: "Change account settings, including possible signer and authorization controls.",
  changeTrust: "Create, modify or remove a trustline for an asset.",
  allowTrust: "Change whether an account is authorized to hold an issued asset.",
  accountMerge: "Permanently merge away the source account and transfer its remaining XLM.",
  inflation: "Legacy inflation operation; check whether the network accepts it.",
  manageData: "Write or remove a named piece of account data.",
  bumpSequence: "Advance the account sequence number.",
  manageBuyOffer: "Place, change or remove an order to buy an asset on the Stellar DEX.",
  pathPaymentStrictSend: "Exchange through a payment path using an exact sending amount.",
  createClaimableBalance: "Lock an asset in a balance claimable under specified conditions.",
  claimClaimableBalance: "Claim funds from an existing claimable balance.",
  beginSponsoringFutureReserves: "Begin paying the minimum reserve for another account's entries.",
  endSponsoringFutureReserves: "End the current reserve sponsorship interval.",
  revokeSponsorship: "Transfer or revoke reserve sponsorship of a ledger entry.",
  clawback: "Issuer forcibly withdraws an asset from an account.",
  clawbackClaimableBalance: "Issuer forcibly withdraws a claimable balance.",
  setTrustLineFlags: "Issuer changes an account trustline's authorization or clawback flags.",
  liquidityPoolDeposit: "Deposit assets into an automated-market-maker liquidity pool.",
  liquidityPoolWithdraw: "Withdraw assets from an automated-market-maker liquidity pool.",
};

/** Keep any addition to the classic operation list explicit and reviewable. */
export const SOROBAN_OPERATION_DESCRIPTIONS: Readonly<Record<string, string>> = {
  invokeHostFunction: "Soroban contract call: arguments, authorization and effects are NOT explained.",
  extendFootprintTtl: "Extend Soroban ledger-entry expiration; effects require separate review.",
  restoreFootprint: "Restore archived Soroban ledger entries; effects require separate review.",
};

function formatEpochPlain(secondsStr: string): string {
  if (!/^\d{1,15}$/.test(secondsStr)) return `Unix second ${secondsStr}`;
  const ms = Number(secondsStr) * 1000;
  if (!Number.isFinite(ms)) return `Unix second ${secondsStr}`;
  const date = new Date(ms);
  const utc = date.toISOString().replace(".000Z", "Z");
  try {
    const local = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "long",
    }).format(date);
    return `${local} (${utc}, ledger close time)`;
  } catch {
    return `${utc} (ledger close time)`;
  }
}

/** Explains a decoded Stellar ClaimPredicate object in plain words. */
export function describeClaimPredicate(predicate: unknown, depth = 0): string {
  if (!predicate || typeof predicate !== "object" || depth > 4) return "unknown condition";
  const pred = predicate as {
    type?: string;
    absBefore?: bigint | string | number;
    relBefore?: bigint | string | number;
    notPredicate?: unknown;
    andPredicates?: unknown[];
    orPredicates?: unknown[];
    toXdr?: (encoding: string) => string;
  };
  if (pred.type === "claimPredicateUnconditional") return "can claim any time";
  if (pred.type === "claimPredicateBeforeAbsoluteTime" && pred.absBefore !== undefined) {
    return `can claim before ${formatEpochPlain(String(pred.absBefore))}`;
  }
  if (pred.type === "claimPredicateBeforeRelativeTime" && pred.relBefore !== undefined) {
    return `can claim within ${String(pred.relBefore)} seconds of creation`;
  }
  if (pred.type === "claimPredicateNot") {
    const inner = pred.notPredicate as {
      type?: string;
      absBefore?: bigint | string | number;
    } | undefined;
    if (inner?.type === "claimPredicateBeforeAbsoluteTime" && inner.absBefore !== undefined) {
      return `not before ${formatEpochPlain(String(inner.absBefore))} (can claim at or after this time)`;
    }
    return `NOT (${describeClaimPredicate(inner, depth + 1)})`;
  }
  if (pred.type === "claimPredicateAnd" && Array.isArray(pred.andPredicates)) {
    return pred.andPredicates.map((item) => describeClaimPredicate(item, depth + 1)).join(" AND ");
  }
  if (pred.type === "claimPredicateOr" && Array.isArray(pred.orPredicates)) {
    return pred.orPredicates.map((item) => describeClaimPredicate(item, depth + 1)).join(" OR ");
  }
  return pred.toXdr ? `predicate XDR: ${pred.toXdr("base64")}` : "unknown condition";
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}
function plain(value: unknown): string {
  if (value === undefined || value === null) return "none";
  if (typeof value === "string") return value.slice(0, 500);
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (Array.isArray(value)) return value.map(plain).join(", ");
  if (value instanceof Uint8Array) return Array.from(value, x => x.toString(16).padStart(2, "0")).join("").slice(0, 500);
  const object = asRecord(value);
  if (typeof object.getCode === "function" && typeof object.getIssuer === "function") {
    try {
      const asset = value as { isNative: () => boolean; getCode: () => string; getIssuer: () => string };
      return asset.isNative() ? "XLM (native)" : asset.getCode() + ":" + asset.getIssuer();
    } catch { return "unrecognized asset"; }
  }
  if (typeof object.getLiquidityPoolId === "function") return String(object.getLiquidityPoolId());
  if (typeof object.destination === "string" && object.predicate) {
    return `${object.destination} (${describeClaimPredicate(object.predicate)})`;
  }
  if (Object.getPrototypeOf(value) === Object.prototype) {
    return Object.entries(object).filter(([, v]) => v !== undefined).map(([k, v]) => k + ": " + plain(v)).join(", ");
  }
  return "structured value — examine raw XDR in a trusted wallet";
}
const VISIBLE_FIELDS = [
  "destination", "startingBalance", "asset", "amount", "sendAsset", "sendAmount", "destAsset",
  "destAmount", "sendMax", "destMin", "path", "buyAmount", "line", "assetCode", "inflationDest", "flags", "name", "value", "account", "seller", "selling", "buying", "price", "offerId", "signer",
  "masterWeight", "lowThreshold", "medThreshold", "highThreshold", "homeDomain", "setFlags",
  "clearFlags", "trustor", "authorize", "limit", "dataName", "dataValue", "bumpTo",
  "balanceId", "claimants", "sponsoredId", "from", "to", "liquidityPoolId", "maxAmountA",
  "maxAmountB", "minAmountA", "minAmountB", "minPrice", "maxPrice", "shares",
] as const;

export function describeClassicOperation(input: { type: string; source?: string; [key: string]: unknown }, transactionSource: string, index = 1): {
  operation: InspectedOperation;
  risks: InspectionRisk[];
} {
  const type = input.type;
  const isRevoke = /^revoke(?:Account|Trustline|Offer|Data|ClaimableBalance|LiquidityPool|Signer)Sponsorship$/.test(type);
  const description = CLASSIC_OPERATION_DESCRIPTIONS[isRevoke ? "revokeSponsorship" : type] ?? SOROBAN_OPERATION_DESCRIPTIONS[type];
  const risks: InspectionRisk[] = [];
  const risk = (level: RiskLevel, message: string) => risks.push({ level, message, operation: index });
  if (!description) risk("warning", "Unknown operation type. Do not assume the operation is harmless.");
  if (input.source && input.source !== transactionSource) risk("warning", "This operation uses a different source account from the transaction.");
  if (type === "accountMerge") risk("critical", "Account merge can permanently close the source account.");
  if (type === "setOptions") {
    if (["signer", "masterWeight", "lowThreshold", "medThreshold", "highThreshold"].some(key => input[key] !== undefined && input[key] !== null)) {
      risk("critical", "Account signer or threshold changes may transfer control of the account.");
    }
  }
  if (isRevoke || ["beginSponsoringFutureReserves", "endSponsoringFutureReserves", "revokeSponsorship"].includes(type)) risk("warning", "Reserve sponsorship is changing.");
  if (["allowTrust", "setTrustLineFlags", "clawback", "clawbackClaimableBalance"].includes(type)) risk("warning", "Issuer authorization or clawback behavior is changing.");
  if (type === "changeTrust") risk("warning", "A trustline is being changed. Verify the full asset issuer.");
  if (type === "invokeHostFunction") risk("warning", "Contract call cannot be explained here. Do not treat it as safe.");
  if (type === "extendFootprintTtl" || type === "restoreFootprint") risk("warning", "Soroban operation is not fully inspected.");
  const fields = VISIBLE_FIELDS.filter(name => input[name] !== undefined).map(name => ({
    name, value: type === "manageData" && name === "value" && input[name] instanceof Uint8Array
      ? new TextDecoder().decode(input[name]) + " (hex: " + plain(input[name]) + ")" : plain(input[name]),
  }));
  if (type === "manageData" && input.value === undefined) fields.push({ name: "value", value: "Delete entry" });
  return {
    operation: {
      index, type, source: input.source ?? transactionSource,
      explanation: description ?? "Unknown Stellar operation — effects could not be explained.",
      fields,
    },
    risks,
  };
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}
export function inspectTransactionXdr(xdr: string, networkChoice: InspectorNetwork): InspectionResult {
  if (networkChoice !== "mainnet" && networkChoice !== "testnet") return { ok: false, message: "Select Mainnet or Testnet for hashing." };
  const raw = xdr.trim();
  if (!raw) return { ok: false, message: "Paste a transaction envelope XDR to inspect." };
  if (raw.length > MAX_INSPECT_XDR_LENGTH) return { ok: false, message: "XDR is too large to inspect (100,000 characters maximum)." };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return { ok: false, message: "XDR must be base64 text; malformed input was rejected." };
  const passphrase = networkChoice === "testnet" ? STELLAR_TESTNET_PASSPHRASE : "Public Global Stellar Network ; September 2015";
  try {
    const decoded = TransactionBuilder.fromXDR(raw, passphrase);
    const feeBump = decoded instanceof FeeBumpTransaction ? decoded : null;
    const inner = feeBump ? feeBump.innerTransaction : decoded;
    if (!(inner instanceof Transaction)) return { ok: false, message: "Unsupported Stellar transaction envelope." };
    if (inner.operations.length > 100) return { ok: false, message: "Transaction exceeds the inspection operation limit." };
    const operations: InspectedOperation[] = [];
    const risks: InspectionRisk[] = [];
    for (const [index, op] of inner.operations.entries()) {
      const result = describeClassicOperation(op as unknown as { type: string; source?: string; [key: string]: unknown }, inner.source, index + 1);
      if (result.operation.explanation.startsWith("Unknown Stellar operation")) return { ok: false, message: "Unknown Stellar operation type; cannot inspect this envelope." };
      operations.push(result.operation);
      risks.push(...result.risks);
    }
    if (!inner.timeBounds || inner.timeBounds.maxTime === "0") risks.push({ level: "warning", message: "Transaction has no finite expiry time; it could be submitted much later." });
    const memoObject = inner.memo as unknown as { type: string; value?: unknown };
    const memo = memoObject.type === "none" ? "No memo" : memoObject.type + ": " + (memoObject.type === "text" && memoObject.value instanceof Uint8Array ? new TextDecoder().decode(memoObject.value) : plain(memoObject.value));
    return {
      ok: true,
      value: {
        networkChoice, source: inner.source, sequence: inner.sequence, feeStroops: String(inner.fee),
        hash: toHex(decoded.hash()), memo,
        timeBounds: inner.timeBounds ? String(inner.timeBounds.minTime) + " to " + String(inner.timeBounds.maxTime) : "No time bounds",
        signatures: inner.signatures.length,
        feeBump: feeBump ? {
          feeSource: feeBump.feeSource, outerFeeStroops: String(feeBump.fee),
          outerSignatures: feeBump.signatures.length,
        } : null,
        operations, risks,
      },
    };
  } catch {
    return { ok: false, message: "The XDR could not be decoded as a Stellar transaction or fee-bump envelope." };
  }
}
