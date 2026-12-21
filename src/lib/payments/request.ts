import { isValidStellarDestinationAddress, isValidStellarPublicKey } from "../stellar/address";
import { parsePaymentAmount } from "./money";

/** An exact issued asset: the same code with another issuer is a different asset. */
export interface RequestIssuedAsset {
  readonly code: string;
  readonly issuer: string;
}

/** An unauthenticated reusable request, never payment or invoice evidence. */
export interface TestnetPaymentRequest {
  readonly destination: string;
  readonly amount: string;
  readonly network: "testnet";
  /** `"XLM"` for native lumens (version 1 links), or an exact issued asset (version 2 links). */
  readonly asset: "XLM" | RequestIssuedAsset;
  /** Optional UTC expiry timestamp (ISO-8601, version 3 links). Reminder only; anyone can edit a link. */
  readonly expiresAt?: string;
}

export interface CreateRequestOptions {
  readonly expiresAt?: string;
}

type RequestResult = { ok: true; request: TestnetPaymentRequest } | { ok: false; message: string };

const MAX_FRAGMENT_LENGTH = 512;
const V1_FIELDS = ["v", "network", "asset", "to", "amount"];
const V2_FIELDS = ["v", "network", "code", "issuer", "to", "amount"];
const V3_NATIVE_FIELDS = ["v", "network", "asset", "to", "amount", "expires"];
const V3_ISSUED_FIELDS = ["v", "network", "code", "issuer", "to", "amount", "expires"];
// Maximum valid ECMAScript Date timestamp in whole seconds (8.64e15 ms / 1000).
const MAX_EXPIRY_SECONDS = 8_640_000_000_000;
const EXPIRY_SECONDS = /^[1-9]\d{0,12}$/;
// Classic Stellar asset codes: 1-12 ASCII letters or digits, case-sensitive.
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;

export function isIssuedRequestAsset(asset: TestnetPaymentRequest["asset"]): asset is RequestIssuedAsset {
  return typeof asset === "object";
}

function normalizeExpiryIso(value: unknown): { ok: true; expiresAt: string; seconds: number } | { ok: false; message: string } {
  if (typeof value !== "string" || value.length === 0) {
    return { ok: false, message: "Enter a valid UTC expiry date and time." };
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) {
    return { ok: false, message: "Enter a valid UTC expiry date and time." };
  }
  const seconds = Math.floor(ms / 1000);
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_EXPIRY_SECONDS) {
    return { ok: false, message: "Expiry date is outside the supported range." };
  }
  return { ok: true, expiresAt: new Date(seconds * 1000).toISOString(), seconds };
}

function checkAsset(asset: unknown): { ok: true; asset: "XLM" | RequestIssuedAsset } | { ok: false; message: string } {
  if (asset === "XLM") return { ok: true, asset };
  if (typeof asset !== "object" || asset === null) return { ok: false, message: "Choose XLM or an issued asset." };
  const { code, issuer } = asset as Record<string, unknown>;
  if (typeof code !== "string" || !ASSET_CODE.test(code)) return { ok: false, message: "Enter an asset code of 1 to 12 letters or digits." };
  // An issued "XLM" would look like native lumens; refuse it instead of guessing.
  if (code.toUpperCase() === "XLM") return { ok: false, message: "XLM is the native asset. Choose XLM instead of an issued asset." };
  if (!isValidStellarPublicKey(issuer)) return { ok: false, message: "Enter the full issuer public G-address." };
  return { ok: true, asset: Object.freeze({ code, issuer }) };
}

export function createTestnetPaymentRequest(
  destination: string,
  amount: string,
  asset: "XLM" | RequestIssuedAsset = "XLM",
  options?: CreateRequestOptions,
): RequestResult {
  if (!isValidStellarDestinationAddress(destination)) return { ok: false, message: "Enter a valid recipient G-address or muxed M-address." };
  const checkedAsset = checkAsset(asset);
  if (!checkedAsset.ok) return checkedAsset;
  const parsed = parsePaymentAmount(amount);
  if (!parsed.ok) return { ok: false, message: parsed.error.message };
  let expiresAt: string | undefined;
  if (options?.expiresAt !== undefined) {
    const checkedExpiry = normalizeExpiryIso(options.expiresAt);
    if (!checkedExpiry.ok) return checkedExpiry;
    expiresAt = checkedExpiry.expiresAt;
  }
  return {
    ok: true,
    request: Object.freeze({
      destination,
      amount: parsed.value.value,
      network: "testnet",
      asset: checkedAsset.asset,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    }),
  };
}

function hasExactly(params: URLSearchParams, fields: readonly string[]): boolean {
  return [...params.keys()].length === fields.length && fields.every((key) => params.getAll(key).length === 1);
}

/**
 * Parses an untrusted `#...` request fragment. Version 1 is native XLM only; version 2 is an
 * exact issued asset; version 3 adds an optional expiry timestamp (Unix seconds) to either.
 * Anything unknown, missing, repeated, extra or malformed is rejected, never repaired.
 */
export function parsePaymentRequestFragment(fragment: string): RequestResult {
  const invalid = { ok: false as const, message: "This payment request is invalid or unsupported. Ask the sender for a new Testnet request link." };
  if (!fragment.startsWith("#") || fragment.length > MAX_FRAGMENT_LENGTH || /%(?![0-9a-f]{2})/i.test(fragment)) return invalid;
  const params = new URLSearchParams(fragment.slice(1));
  if (params.getAll("v").length !== 1 || params.get("network") !== "testnet") return invalid;
  let result: RequestResult;
  if (params.get("v") === "1") {
    if (!hasExactly(params, V1_FIELDS) || params.get("asset") !== "XLM") return invalid;
    result = createTestnetPaymentRequest(params.get("to") ?? "", params.get("amount") ?? "");
  } else if (params.get("v") === "2") {
    // Version 2 is strict about structure too: no empty or value-less segments.
    if (!hasExactly(params, V2_FIELDS) || fragment.slice(1).split("&").some((part) => !/^[a-z]+=[^=]+$/.test(part))) return invalid;
    result = createTestnetPaymentRequest(params.get("to") ?? "", params.get("amount") ?? "", { code: params.get("code") ?? "", issuer: params.get("issuer") ?? "" });
  } else if (params.get("v") === "3") {
    if (fragment.slice(1).split("&").some((part) => !/^[a-z]+=[^=]+$/.test(part))) return invalid;
    const expiresRaw = params.get("expires") ?? "";
    if (!EXPIRY_SECONDS.test(expiresRaw)) return invalid;
    const seconds = Number(expiresRaw);
    if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_EXPIRY_SECONDS) return invalid;
    const expiresAt = new Date(seconds * 1000).toISOString();
    if (hasExactly(params, V3_NATIVE_FIELDS)) {
      if (params.get("asset") !== "XLM") return invalid;
      result = createTestnetPaymentRequest(params.get("to") ?? "", params.get("amount") ?? "", "XLM", { expiresAt });
    } else if (hasExactly(params, V3_ISSUED_FIELDS)) {
      result = createTestnetPaymentRequest(
        params.get("to") ?? "",
        params.get("amount") ?? "",
        { code: params.get("code") ?? "", issuer: params.get("issuer") ?? "" },
        { expiresAt },
      );
    } else {
      return invalid;
    }
  } else {
    return invalid;
  }
  return result;
}

export function paymentRequestFragment(request: TestnetPaymentRequest): string {
  const checked = createTestnetPaymentRequest(
    request.destination,
    request.amount,
    request.asset,
    request.expiresAt !== undefined ? { expiresAt: request.expiresAt } : undefined,
  );
  if (!checked.ok || request.network !== "testnet") throw new Error("Invalid Testnet request");
  const { asset, destination, amount, expiresAt } = checked.request;
  if (expiresAt !== undefined) {
    const expires = String(Math.floor(Date.parse(expiresAt) / 1000));
    if (!isIssuedRequestAsset(asset)) {
      return "#" + new URLSearchParams({ v: "3", network: "testnet", asset: "XLM", to: destination, amount, expires });
    }
    return "#" + new URLSearchParams({ v: "3", network: "testnet", code: asset.code, issuer: asset.issuer, to: destination, amount, expires });
  }
  if (!isIssuedRequestAsset(asset)) return "#" + new URLSearchParams({ v: "1", network: "testnet", asset: "XLM", to: destination, amount });
  return "#" + new URLSearchParams({ v: "2", network: "testnet", code: asset.code, issuer: asset.issuer, to: destination, amount });
}

export function isRequestExpired(request: Pick<TestnetPaymentRequest, "expiresAt">, nowMs = Date.now()): boolean {
  if (request.expiresAt === undefined) return false;
  const expiresMs = Date.parse(request.expiresAt);
  if (!Number.isFinite(expiresMs)) return true;
  return nowMs >= expiresMs;
}

export interface RequestTimeLeft {
  readonly expired: boolean;
  readonly label: string;
  /** Safe bounded delay (<= 60_000 ms) for the next UI refresh so far-future dates never overflow setTimeout. */
  readonly nextTickMs: number | null;
}

const MAX_TIMER_SLICE_MS = 60_000;

export function formatRequestTimeLeft(expiresAt: string, nowMs = Date.now()): RequestTimeLeft {
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
    return { expired: true, label: "Expired", nextTickMs: null };
  }
  const remainingMs = expiresMs - nowMs;
  const totalSeconds = Math.ceil(remainingMs / 1000);
  if (totalSeconds < 60) {
    const nextTickMs = remainingMs <= 1000 ? remainingMs : ((remainingMs - 1) % 1000) + 1;
    return {
      expired: false,
      label: `${totalSeconds} second${totalSeconds === 1 ? "" : "s"} left`,
      nextTickMs,
    };
  }
  if (totalSeconds < 3600) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    const nextTickMs = remainingMs <= 1000 ? remainingMs : ((remainingMs - 1) % 1000) + 1;
    return {
      expired: false,
      label: `${mins}m ${secs}s left`,
      nextTickMs,
    };
  }
  if (totalSeconds < 86_400) {
    const hours = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    return {
      expired: false,
      label: `${hours}h ${mins}m left`,
      nextTickMs: Math.min(remainingMs - 3_599_000, MAX_TIMER_SLICE_MS),
    };
  }
  const totalDays = Math.floor(totalSeconds / 86_400);
  if (totalDays < 365) {
    const hours = Math.floor((totalSeconds % 86_400) / 3600);
    return {
      expired: false,
      label: `${totalDays} day${totalDays === 1 ? "" : "s"} ${hours}h left`,
      nextTickMs: MAX_TIMER_SLICE_MS,
    };
  }
  const years = Math.floor(totalDays / 365);
  return {
    expired: false,
    label: `${years} year${years === 1 ? "" : "s"} left`,
    nextTickMs: MAX_TIMER_SLICE_MS,
  };
}
