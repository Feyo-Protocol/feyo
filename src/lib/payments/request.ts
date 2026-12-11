import { isValidStellarPublicKey } from "../stellar/address";
import { parsePaymentAmount } from "./money";

/** An unauthenticated reusable request, never payment or invoice evidence. */
export interface TestnetPaymentRequest {
  readonly destination: string;
  readonly amount: string;
  readonly network: "testnet";
  readonly asset: "XLM";
}

type RequestResult = { ok: true; request: TestnetPaymentRequest } | { ok: false; message: string };
const fields = ["v", "network", "asset", "to", "amount"];

export function createTestnetPaymentRequest(destination: string, amount: string): RequestResult {
  if (!isValidStellarPublicKey(destination)) return { ok: false, message: "Enter a valid recipient public G-address." };
  const parsed = parsePaymentAmount(amount);
  if (!parsed.ok) return { ok: false, message: parsed.error.message };
  return { ok: true, request: Object.freeze({ destination, amount: parsed.value.value, network: "testnet", asset: "XLM" }) };
}

export function parsePaymentRequestFragment(fragment: string): RequestResult {
  const invalid = { ok: false as const, message: "This payment request is invalid or unsupported. Ask the sender for a new Testnet XLM link." };
  if (!fragment.startsWith("#") || fragment.length > 512 || /%(?![0-9a-f]{2})/i.test(fragment)) return invalid;
  const params = new URLSearchParams(fragment.slice(1));
  if ([...params.keys()].length !== fields.length || fields.some((key) => params.getAll(key).length !== 1) ||
    params.get("v") !== "1" || params.get("network") !== "testnet" || params.get("asset") !== "XLM") return invalid;
  return createTestnetPaymentRequest(params.get("to") ?? "", params.get("amount") ?? "");
}

export function paymentRequestFragment(request: TestnetPaymentRequest): string {
  const checked = createTestnetPaymentRequest(request.destination, request.amount);
  if (!checked.ok || request.network !== "testnet" || request.asset !== "XLM") throw new Error("Invalid Testnet request");
  return "#" + new URLSearchParams({ v: "1", network: "testnet", asset: "XLM", to: checked.request.destination, amount: checked.request.amount });
}
