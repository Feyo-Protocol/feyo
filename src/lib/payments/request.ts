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
}

type RequestResult = { ok: true; request: TestnetPaymentRequest } | { ok: false; message: string };

const MAX_FRAGMENT_LENGTH = 512;
const V1_FIELDS = ["v", "network", "asset", "to", "amount"];
const V2_FIELDS = ["v", "network", "code", "issuer", "to", "amount"];
// Classic Stellar asset codes: 1-12 ASCII letters or digits, case-sensitive.
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;

export function isIssuedRequestAsset(asset: TestnetPaymentRequest["asset"]): asset is RequestIssuedAsset {
  return typeof asset === "object";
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

export function createTestnetPaymentRequest(destination: string, amount: string, asset: "XLM" | RequestIssuedAsset = "XLM"): RequestResult {
  if (!isValidStellarDestinationAddress(destination)) return { ok: false, message: "Enter a valid recipient G-address or muxed M-address." };
  const checkedAsset = checkAsset(asset);
  if (!checkedAsset.ok) return checkedAsset;
  const parsed = parsePaymentAmount(amount);
  if (!parsed.ok) return { ok: false, message: parsed.error.message };
  return { ok: true, request: Object.freeze({ destination, amount: parsed.value.value, network: "testnet", asset: checkedAsset.asset }) };
}

function hasExactly(params: URLSearchParams, fields: readonly string[]): boolean {
  return [...params.keys()].length === fields.length && fields.every((key) => params.getAll(key).length === 1);
}

/**
 * Parses an untrusted `#...` request fragment. Version 1 is native XLM only; version 2 is an
 * exact issued asset. Anything unknown, missing, repeated, extra or malformed is rejected, never repaired.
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
  } else {
    return invalid;
  }
  return result;
}

export function paymentRequestFragment(request: TestnetPaymentRequest): string {
  const checked = createTestnetPaymentRequest(request.destination, request.amount, request.asset);
  if (!checked.ok || request.network !== "testnet") throw new Error("Invalid Testnet request");
  const { asset, destination, amount } = checked.request;
  if (!isIssuedRequestAsset(asset)) return "#" + new URLSearchParams({ v: "1", network: "testnet", asset: "XLM", to: destination, amount });
  return "#" + new URLSearchParams({ v: "2", network: "testnet", code: asset.code, issuer: asset.issuer, to: destination, amount });
}
