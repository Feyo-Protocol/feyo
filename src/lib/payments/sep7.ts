import { STELLAR_TESTNET_PASSPHRASE } from "../stellar/network";
import { createTestnetPaymentRequest, type TestnetPaymentRequest } from "./request";

const prefix = "web+stellar:pay?";
const fields = new Set(["destination", "amount", "network_passphrase", "msg"]);

export function createSep7Link(request: TestnetPaymentRequest): string {
  const result = createTestnetPaymentRequest(request.destination, request.amount, request.asset);
  if (!result.ok || request.network !== "testnet" || request.asset !== "XLM") {
    throw new Error("SEP-7 export supports native XLM on Testnet only.");
  }
  return prefix + [
    ["destination", result.request.destination],
    ["amount", result.request.amount],
    ["network_passphrase", STELLAR_TESTNET_PASSPHRASE],
  ].map(([key, value]) => key + "=" + encodeURIComponent(value)).join("&");
}

/** Read untrusted input into a reusable review request. This never builds a draft. */
export function parseSep7Link(input: string) {
  const fail = (message: string) => ({ ok: false as const, message });
  if (!input.startsWith(prefix)) return fail("Only web+stellar:pay links are supported. SEP-7 tx links are unsupported.");
  if (input.length > 8192 || input.includes("#")) return fail("Invalid SEP-7 link length or fragment.");
  const values = new Map<string, string>();
  for (const segment of input.slice(prefix.length).split("&")) {
    const separator = segment.indexOf("=");
    if (separator < 1) return fail("Invalid SEP-7 parameter.");
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent(segment.slice(0, separator));
      value = decodeURIComponent(segment.slice(separator + 1));
    } catch {
      return fail("Invalid percent encoding in SEP-7 link.");
    }
    if (values.has(key)) return fail(`Duplicate SEP-7 field: ${key}.`);
    values.set(key, value);
  }
  if (!values.has("network_passphrase")) return fail("Missing Testnet network passphrase. SEP-7 defaults to Mainnet.");
  if (values.get("network_passphrase") !== STELLAR_TESTNET_PASSPHRASE) return fail("The SEP-7 network passphrase must identify Stellar Testnet.");
  for (const key of values.keys()) {
    if (!fields.has(key)) return fail(`Unsupported SEP-7 field: ${key}.`);
  }
  const message = values.get("msg") ?? "";
  if ([...message].length > 300) return fail("SEP-7 message exceeds 300 characters.");
  const result = createTestnetPaymentRequest(values.get("destination") ?? "", values.get("amount") ?? "");
  return result.ok ? { ...result, senderMessage: message } : result;
}
