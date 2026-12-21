import { parseStellarDestination, isValidStellarPublicKey } from "../stellar/address";
import { matchesAmountAndAsset, type IncomingAsset, type IncomingPayment } from "../stellar/incoming-payments";
import { MAX_STROOPS, parsePaymentAmount } from "./money";
import { createTestnetPaymentRequest, isIssuedRequestAsset, paymentRequestFragment, type RequestIssuedAsset, type TestnetPaymentRequest } from "./request";

export const BILL_SPLITS_STORAGE_KEY = "feyo.testnet.bill-splits.v1";
export const MAX_BILL_SPLITS = 25;
export const MAX_SPLIT_PEOPLE = 50;
const MAX_STORAGE_LENGTH = 200_000;
const STROOPS_PER_UNIT = BigInt("10000000");
const ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;

export type SplitMode = "equal" | "custom";

export interface ConfirmedSharePayment {
  readonly operationId: string;
  readonly transactionHash: string;
  readonly from: string;
  readonly amount: string;
  readonly createdAt: string;
}

export interface SplitShare {
  readonly id: string;
  readonly name: string;
  readonly amount: string;
  readonly amountStroops: string;
  readonly remainderStroops: string;
  readonly confirmedPayment?: ConfirmedSharePayment;
  readonly rejectedOperationIds: readonly string[];
}

export interface BillSplit {
  readonly id: string;
  readonly title: string;
  readonly destination: string;
  readonly asset: "XLM" | RequestIssuedAsset;
  readonly totalAmount: string;
  readonly totalStroops: string;
  readonly mode: SplitMode;
  readonly remainderStroops: string;
  readonly createdAt: string;
  readonly shares: readonly SplitShare[];
}

export interface EqualSplitInput {
  readonly mode: "equal";
  readonly title?: string;
  readonly destination: string;
  readonly asset?: "XLM" | RequestIssuedAsset;
  readonly totalAmount: string;
  readonly names: readonly string[];
}

export interface CustomShareInput {
  readonly name: string;
  readonly amount: string;
}

export interface CustomSplitInput {
  readonly mode: "custom";
  readonly title?: string;
  readonly destination: string;
  readonly asset?: "XLM" | RequestIssuedAsset;
  readonly totalAmount: string;
  readonly shares: readonly CustomShareInput[];
}

export type CreateBillSplitInput = EqualSplitInput | CustomSplitInput;

export type CreateBillSplitResult =
  | { ok: true; split: BillSplit }
  | { ok: false; message: string };

export interface ShareMatchView {
  readonly share: SplitShare;
  readonly request: TestnetPaymentRequest;
  readonly requestFragment: string;
  readonly status: "confirmed" | "possible_match" | "unpaid";
  readonly possibleMatch: IncomingPayment | null;
}

export interface BillSplitProgress {
  readonly shares: readonly ShareMatchView[];
  readonly totalStroops: bigint;
  readonly confirmedStroops: bigint;
  readonly possibleMatchStroops: bigint;
  readonly remainingToConfirmStroops: bigint;
  readonly totalFormatted: string;
  readonly confirmedFormatted: string;
  readonly possibleMatchFormatted: string;
  readonly remainingToConfirmFormatted: string;
}

export function formatStroops(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_UNIT;
  const fraction = (stroops % STROOPS_PER_UNIT)
    .toString()
    .padStart(7, "0")
    .replace(/0+$/, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
}

function cleanLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.replace(/[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu, " ").trim().slice(0, 48);
  return trimmed.length > 0 ? trimmed : fallback;
}

function makeId(prefix: string, seedIndex?: number): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${seedIndex ?? 0}-${Math.random().toString(36).slice(2, 10)}`;
}

function validateAsset(asset: "XLM" | RequestIssuedAsset | undefined): { ok: true; asset: "XLM" | RequestIssuedAsset } | { ok: false; message: string } {
  if (asset === undefined || asset === "XLM") return { ok: true, asset: "XLM" };
  if (typeof asset !== "object" || asset === null) return { ok: false, message: "Choose XLM or an issued asset." };
  if (!ASSET_CODE.test(asset.code) || asset.code.toUpperCase() === "XLM") {
    return { ok: false, message: "Enter an issued asset code of 1 to 12 letters or digits (not XLM)." };
  }
  if (!isValidStellarPublicKey(asset.issuer)) {
    return { ok: false, message: "Enter the full issuer public G-address." };
  }
  return { ok: true, asset: Object.freeze({ code: asset.code, issuer: asset.issuer }) };
}

/**
 * Splits a bill into exact stroop shares. In equal mode, remainder stroops are added
 * 1 stroop at a time starting from the first person so shares add up to the exact total.
 * Names stay strictly local and never enter request links.
 */
export function createBillSplit(
  input: CreateBillSplitInput,
  options: { nowMs?: number; splitId?: string; shareIds?: readonly string[] } = {},
): CreateBillSplitResult {
  if (!parseStellarDestination(input.destination)) {
    return { ok: false, message: "Enter a valid recipient G-address or muxed M-address." };
  }
  const checkedAsset = validateAsset(input.asset);
  if (!checkedAsset.ok) return checkedAsset;
  const parsedTotal = parsePaymentAmount(input.totalAmount);
  if (!parsedTotal.ok) return { ok: false, message: parsedTotal.error.message };
  const totalStroops = parsedTotal.value.minorUnits;

  const nowMs = options.nowMs ?? Date.now();
  const createdAt = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
  const splitId = options.splitId ?? makeId("split");
  if (!ID_PATTERN.test(splitId)) return { ok: false, message: "Invalid split identifier." };

  const title = cleanLabel(input.title, "Bill split");
  const shares: SplitShare[] = [];
  let splitRemainder = BigInt(0);

  if (input.mode === "equal") {
    const count = input.names.length;
    if (count < 2 || count > MAX_SPLIT_PEOPLE) {
      return { ok: false, message: `Enter between 2 and ${MAX_SPLIT_PEOPLE} people to split a bill.` };
    }
    const countBig = BigInt(count);
    if (totalStroops < countBig) {
      return {
        ok: false,
        message: `Total ${parsedTotal.value.value} is too small to split among ${count} people (each share must be at least 0.0000001).`,
      };
    }
    const base = totalStroops / countBig;
    splitRemainder = totalStroops % countBig;
    for (let i = 0; i < count; i += 1) {
      const extra = BigInt(i) < splitRemainder ? BigInt(1) : BigInt(0);
      const shareStroops = base + extra;
      const amount = formatStroops(shareStroops);
      const req = createTestnetPaymentRequest(input.destination, amount, checkedAsset.asset);
      if (!req.ok) return { ok: false, message: req.message };
      const id = options.shareIds?.[i] ?? makeId("share", i);
      if (!ID_PATTERN.test(id)) return { ok: false, message: "Invalid share identifier." };
      shares.push(Object.freeze({
        id,
        name: cleanLabel(input.names[i], `Person ${i + 1}`),
        amount: req.request.amount,
        amountStroops: shareStroops.toString(),
        remainderStroops: extra.toString(),
        rejectedOperationIds: Object.freeze([]),
      }));
    }
  } else {
    const count = input.shares.length;
    if (count < 2 || count > MAX_SPLIT_PEOPLE) {
      return { ok: false, message: `Enter between 2 and ${MAX_SPLIT_PEOPLE} people to split a bill.` };
    }
    let sum = BigInt(0);
    for (let i = 0; i < count; i += 1) {
      const entry = input.shares[i];
      const parsedShare = parsePaymentAmount(entry.amount);
      if (!parsedShare.ok) {
        return { ok: false, message: `Share ${i + 1} (${cleanLabel(entry.name, `Person ${i + 1}`)}): ${parsedShare.error.message}` };
      }
      const req = createTestnetPaymentRequest(input.destination, parsedShare.value.value, checkedAsset.asset);
      if (!req.ok) return { ok: false, message: req.message };
      const id = options.shareIds?.[i] ?? makeId("share", i);
      if (!ID_PATTERN.test(id)) return { ok: false, message: "Invalid share identifier." };
      sum += parsedShare.value.minorUnits;
      shares.push(Object.freeze({
        id,
        name: cleanLabel(entry.name, `Person ${i + 1}`),
        amount: req.request.amount,
        amountStroops: parsedShare.value.minorUnits.toString(),
        remainderStroops: "0",
        rejectedOperationIds: Object.freeze([]),
      }));
    }
    if (sum !== totalStroops) {
      const diff = sum > totalStroops ? sum - totalStroops : totalStroops - sum;
      const relation = sum > totalStroops ? "over" : "short";
      return {
        ok: false,
        message: `Custom shares add up to ${formatStroops(sum)}, which is ${relation} by ${formatStroops(diff)} from the ${parsedTotal.value.value} total.`,
      };
    }
  }

  return {
    ok: true,
    split: Object.freeze({
      id: splitId,
      title,
      destination: input.destination,
      asset: checkedAsset.asset,
      totalAmount: parsedTotal.value.value,
      totalStroops: totalStroops.toString(),
      mode: input.mode,
      remainderStroops: splitRemainder.toString(),
      createdAt,
      shares: Object.freeze(shares),
    }),
  };
}

function splitIncomingAsset(asset: BillSplit["asset"]): IncomingAsset {
  return isIssuedRequestAsset(asset)
    ? { type: "issued", code: asset.code, issuer: asset.issuer }
    : { type: "native", code: "XLM" };
}

/**
 * Matches incoming payments 1-to-1 against unconfirmed shares.
 * One incoming payment (by operationId) can never count for two shares.
 * Rejected operationIds for a share are skipped for that share.
 */
export function evaluateSplitProgress(
  split: BillSplit,
  payments: readonly IncomingPayment[],
): BillSplitProgress {
  const asset = splitIncomingAsset(split.asset);
  const usedOperations = new Set<string>();
  for (const share of split.shares) {
    if (share.confirmedPayment) usedOperations.add(share.confirmedPayment.operationId);
  }

  let confirmedStroops = BigInt(0);
  let possibleMatchStroops = BigInt(0);
  const views: ShareMatchView[] = [];

  for (const share of split.shares) {
    const req = createTestnetPaymentRequest(split.destination, share.amount, split.asset);
    if (!req.ok) throw new Error("Stored split share has invalid request details");
    const requestFragment = paymentRequestFragment(req.request);
    const shareStroops = BigInt(share.amountStroops);

    if (share.confirmedPayment) {
      confirmedStroops += shareStroops;
      views.push({
        share,
        request: req.request,
        requestFragment,
        status: "confirmed",
        possibleMatch: null,
      });
      continue;
    }

    const rejected = new Set(share.rejectedOperationIds);
    let matched: IncomingPayment | null = null;
    for (const payment of payments) {
      if (payment.to !== split.destination) continue;
      if (usedOperations.has(payment.operationId) || rejected.has(payment.operationId)) continue;
      if (!matchesAmountAndAsset(payment, { asset, amount: share.amount })) continue;
      matched = payment;
      usedOperations.add(payment.operationId);
      break;
    }

    if (matched) {
      possibleMatchStroops += shareStroops;
    }

    views.push({
      share,
      request: req.request,
      requestFragment,
      status: matched ? "possible_match" : "unpaid",
      possibleMatch: matched,
    });
  }

  const totalStroops = BigInt(split.totalStroops);
  const remainingToConfirmStroops = totalStroops > confirmedStroops ? totalStroops - confirmedStroops : BigInt(0);

  return {
    shares: views,
    totalStroops,
    confirmedStroops,
    possibleMatchStroops,
    remainingToConfirmStroops,
    totalFormatted: formatStroops(totalStroops),
    confirmedFormatted: formatStroops(confirmedStroops),
    possibleMatchFormatted: formatStroops(possibleMatchStroops),
    remainingToConfirmFormatted: formatStroops(remainingToConfirmStroops),
  };
}

export function confirmShareMatch(split: BillSplit, shareId: string, payment: IncomingPayment): BillSplit {
  if (payment.to !== split.destination) return split;
  const asset = splitIncomingAsset(split.asset);
  const target = split.shares.find((s) => s.id === shareId);
  if (!target || target.confirmedPayment) return split;
  if (!matchesAmountAndAsset(payment, { asset, amount: target.amount })) return split;
  if (split.shares.some((s) => s.confirmedPayment?.operationId === payment.operationId)) return split;

  return Object.freeze({
    ...split,
    shares: Object.freeze(split.shares.map((share) => {
      if (share.id !== shareId) return share;
      return Object.freeze({
        ...share,
        confirmedPayment: Object.freeze({
          operationId: payment.operationId,
          transactionHash: payment.transactionHash,
          from: payment.from,
          amount: payment.amount,
          createdAt: new Date(Date.parse(payment.createdAt)).toISOString(),
        }),
        rejectedOperationIds: Object.freeze(share.rejectedOperationIds.filter((id) => id !== payment.operationId)),
      });
    })),
  });
}

export function rejectShareMatch(split: BillSplit, shareId: string, operationId: string): BillSplit {
  if (!/^[0-9]{1,20}$/.test(operationId)) return split;
  return Object.freeze({
    ...split,
    shares: Object.freeze(split.shares.map((share) => {
      if (share.id !== shareId || share.confirmedPayment) return share;
      if (share.rejectedOperationIds.includes(operationId)) return share;
      return Object.freeze({
        ...share,
        rejectedOperationIds: Object.freeze([...share.rejectedOperationIds, operationId]),
      });
    })),
  });
}

export function unconfirmShareMatch(split: BillSplit, shareId: string): BillSplit {
  return Object.freeze({
    ...split,
    shares: Object.freeze(split.shares.map((share) => {
      if (share.id !== shareId || !share.confirmedPayment) return share;
      const next: SplitShare = {
        id: share.id,
        name: share.name,
        amount: share.amount,
        amountStroops: share.amountStroops,
        remainderStroops: share.remainderStroops,
        rejectedOperationIds: share.rejectedOperationIds,
      };
      return Object.freeze(next);
    })),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCanonicalIso(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 40 && Number.isFinite(Date.parse(value));
}

function validateConfirmedPayment(value: unknown): ConfirmedSharePayment | null {
  if (!isRecord(value)) return null;
  if (typeof value.operationId !== "string" || !/^[0-9]{1,20}$/.test(value.operationId)) return null;
  if (typeof value.transactionHash !== "string" || !/^[0-9a-f]{64}$/.test(value.transactionHash)) return null;
  if (!isValidStellarPublicKey(value.from)) return null;
  if (typeof value.amount !== "string" || !parsePaymentAmount(value.amount).ok) return null;
  if (!isValidIsoTimestamp(value.createdAt)) return null;
  return Object.freeze({
    operationId: value.operationId,
    transactionHash: value.transactionHash,
    from: value.from,
    amount: value.amount,
    createdAt: value.createdAt,
  });
}

function validateStoredSplit(value: unknown): BillSplit | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !ID_PATTERN.test(value.id)) return null;
  if (typeof value.title !== "string" || !isCanonicalIso(value.createdAt)) return null;
  if (value.mode !== "equal" && value.mode !== "custom") return null;
  if (typeof value.destination !== "string" || !parseStellarDestination(value.destination)) return null;
  let asset: "XLM" | RequestIssuedAsset;
  if (value.asset === "XLM") {
    asset = "XLM";
  } else if (isRecord(value.asset) && typeof value.asset.code === "string" && typeof value.asset.issuer === "string") {
    const checked = validateAsset({ code: value.asset.code, issuer: value.asset.issuer });
    if (!checked.ok) return null;
    asset = checked.asset;
  } else {
    return null;
  }
  const parsedTotal = parsePaymentAmount(value.totalAmount);
  if (!parsedTotal.ok || typeof value.totalStroops !== "string" || !/^[1-9]\d*$/.test(value.totalStroops)) return null;
  const totalStroops = BigInt(value.totalStroops);
  if (totalStroops !== parsedTotal.value.minorUnits || totalStroops > MAX_STROOPS) return null;
  if (typeof value.remainderStroops !== "string" || !/^\d+$/.test(value.remainderStroops)) return null;
  if (!Array.isArray(value.shares) || value.shares.length < 2 || value.shares.length > MAX_SPLIT_PEOPLE) return null;

  const shareIds = new Set<string>();
  const confirmedOps = new Set<string>();
  const shares: SplitShare[] = [];
  let sumStroops = BigInt(0);
  let sumRemainder = BigInt(0);

  for (const rawShare of value.shares) {
    if (!isRecord(rawShare)) return null;
    if (typeof rawShare.id !== "string" || !ID_PATTERN.test(rawShare.id) || shareIds.has(rawShare.id)) return null;
    shareIds.add(rawShare.id);
    if (typeof rawShare.name !== "string") return null;
    const parsedShareAmt = parsePaymentAmount(rawShare.amount);
    if (!parsedShareAmt.ok || typeof rawShare.amountStroops !== "string" || !/^[1-9]\d*$/.test(rawShare.amountStroops)) return null;
    if (BigInt(rawShare.amountStroops) !== parsedShareAmt.value.minorUnits) return null;
    if (typeof rawShare.remainderStroops !== "string" || !/^\d+$/.test(rawShare.remainderStroops)) return null;
    if (!Array.isArray(rawShare.rejectedOperationIds) || !rawShare.rejectedOperationIds.every((id) => typeof id === "string" && /^[0-9]{1,20}$/.test(id))) return null;

    let confirmedPayment: ConfirmedSharePayment | undefined;
    if (rawShare.confirmedPayment !== undefined) {
      const checkedConfirmed = validateConfirmedPayment(rawShare.confirmedPayment);
      if (!checkedConfirmed || confirmedOps.has(checkedConfirmed.operationId)) return null;
      const confirmedParsed = parsePaymentAmount(checkedConfirmed.amount);
      if (!confirmedParsed.ok || confirmedParsed.value.minorUnits !== parsedShareAmt.value.minorUnits) return null;
      confirmedOps.add(checkedConfirmed.operationId);
      confirmedPayment = checkedConfirmed;
    }

    sumStroops += parsedShareAmt.value.minorUnits;
    sumRemainder += BigInt(rawShare.remainderStroops);
    shares.push(Object.freeze({
      id: rawShare.id,
      name: cleanLabel(rawShare.name, "Person"),
      amount: parsedShareAmt.value.value,
      amountStroops: rawShare.amountStroops,
      remainderStroops: rawShare.remainderStroops,
      ...(confirmedPayment ? { confirmedPayment } : {}),
      rejectedOperationIds: Object.freeze([...new Set(rawShare.rejectedOperationIds as string[])]),
    }));
  }

  if (sumStroops !== totalStroops || sumRemainder !== BigInt(value.remainderStroops)) return null;

  return Object.freeze({
    id: value.id,
    title: cleanLabel(value.title, "Bill split"),
    destination: value.destination,
    asset,
    totalAmount: parsedTotal.value.value,
    totalStroops: totalStroops.toString(),
    mode: value.mode,
    remainderStroops: value.remainderStroops,
    createdAt: value.createdAt,
    shares: Object.freeze(shares),
  });
}

export function parseBillSplits(raw: string | null): { splits: BillSplit[]; damaged: boolean } {
  if (raw === null || raw === "") return { splits: [], damaged: false };
  if (raw.length > MAX_STORAGE_LENGTH) return { splits: [], damaged: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { splits: [], damaged: true };
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.splits) || Object.keys(parsed).length !== 2) {
    return { splits: [], damaged: true };
  }
  let damaged = parsed.splits.length > MAX_BILL_SPLITS;
  const seen = new Set<string>();
  const valid: BillSplit[] = [];
  for (const item of parsed.splits.slice(0, MAX_BILL_SPLITS)) {
    const split = validateStoredSplit(item);
    if (!split || seen.has(split.id)) {
      damaged = true;
      continue;
    }
    seen.add(split.id);
    valid.push(split);
  }
  return { splits: valid, damaged };
}

export function serializeBillSplits(splits: readonly BillSplit[]): string {
  return JSON.stringify({ version: 1, splits: splits.slice(0, MAX_BILL_SPLITS) });
}

export function readBillSplits(storage: Pick<Storage, "getItem"> | null | undefined): { splits: BillSplit[]; damaged: boolean } {
  if (!storage) return { splits: [], damaged: false };
  try {
    return parseBillSplits(storage.getItem(BILL_SPLITS_STORAGE_KEY));
  } catch {
    return { splits: [], damaged: true };
  }
}

export function writeBillSplits(storage: Pick<Storage, "setItem"> | null | undefined, splits: readonly BillSplit[]): boolean {
  if (!storage) return false;
  try {
    storage.setItem(BILL_SPLITS_STORAGE_KEY, serializeBillSplits(splits));
    return true;
  } catch {
    return false;
  }
}

export function addBillSplit(list: readonly BillSplit[], split: BillSplit): BillSplit[] {
  return [split, ...list.filter((entry) => entry.id !== split.id)].slice(0, MAX_BILL_SPLITS);
}

export function updateBillSplit(list: readonly BillSplit[], updated: BillSplit): BillSplit[] {
  return list.map((entry) => (entry.id === updated.id ? updated : entry));
}

export function deleteBillSplit(list: readonly BillSplit[], id: string): BillSplit[] {
  return list.filter((entry) => entry.id !== id);
}
