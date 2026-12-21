#!/usr/bin/env node
import { parseArgs } from "node:util";
import { fetchTestnetAccountBalances } from "../../src/lib/stellar/account-balances";
import { inspectTransactionXdr } from "../../src/lib/stellar/transaction-inspector";
import {
  createTestnetHorizonVerificationClient,
  prepareTestnetPaymentVerification,
  verifyTestnetPaymentWithTimeout,
} from "../../src/lib/stellar/payment-verification";
import { createTestnetPaymentRequest, paymentRequestFragment } from "../../src/lib/payments/request";

const EXIT = { ok: 0, mismatch: 1, unavailable: 2, input: 3 } as const;
const SECRET = /S[A-Z2-7]{55}/i;
const help: Record<string, string> = {
  main: "feyo <verify|balances|inspect|request> [--json] [--help] — read-only Stellar Testnet checks",
  verify: "feyo verify <hash> --source <G-address> --destination <G/M-address> --amount <decimal> [--asset-code <code> --issuer <G-address>] [--json]",
  balances: "feyo balances <G-address> [--json]",
  inspect: "feyo inspect <envelope-xdr> [--json] (local inspection only; not authorization)",
  request: "feyo request --destination <G/M-address> --amount <decimal> [--asset-code <code> --issuer <G-address>] [--json]",
};

// Strip terminal control/format characters and redact any secret-like strings
// even when a remote observation contains them. Never echo raw user input.
function clean(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(/\p{Cc}|\p{Cf}/gu, "").replace(/S[A-Z2-7]{55}/gi, "[redacted]");
  }
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [String(clean(key)), clean(entry)]));
  }
  return typeof value === "bigint" ? value.toString() : value;
}

function print(result: Record<string, unknown>, json: boolean): void {
  const safe = clean(result);
  if (json) console.log(JSON.stringify(safe));
  else console.log(JSON.stringify(safe, null, 2));
}

const common = { json: { type: "boolean" }, help: { type: "boolean" } } as const;
const payment = {
  destination: { type: "string" }, amount: { type: "string" },
  "asset-code": { type: "string" }, issuer: { type: "string" },
} as const;

async function main(args: string[]): Promise<number> {
  const json = args.includes("--json");
  const finish = (result: Record<string, unknown>, code: number) => {
    print(result, json);
    return code;
  };
  const bad = (message: string) => finish({ status: "invalid_request", message }, EXIT.input);
  if (args.some(arg => SECRET.test(arg))) return bad("Secret-like input refused. Use public data only.");
  const [command, ...rest] = args;
  if (!command || command === "--help" || command === "-h" || (command === "--json" && rest.length === 0)) {
    return finish({ help: help.main }, EXIT.ok);
  }
  if (!Object.prototype.hasOwnProperty.call(help, command) || command === "main") return bad("Unknown command. Run feyo --help.");
  if (rest.includes("--help")) return finish({ help: help[command] }, EXIT.ok);
  try {
    if (command === "balances" || command === "inspect") {
      const { positionals } = parseArgs({ args: rest, options: common, allowPositionals: true });
      if (positionals.length !== 1) return bad(help[command]);
      if (command === "inspect") {
        const result = inspectTransactionXdr(positionals[0], "testnet");
        if (!result.ok) return bad(result.message);
        return finish({ status: "inspected", inspection: result.value }, EXIT.ok);
      }
      const result = await fetchTestnetAccountBalances(positionals[0]);
      if (result.ok) return finish({ status: "available", account: result.value }, EXIT.ok);
      const code = result.error.code;
      return finish({ status: code, message: result.error.message },
        code === "invalid_address" ? EXIT.input : code === "unfunded_account" ? EXIT.mismatch : EXIT.unavailable);
    }

    if (command === "request") {
      const { values } = parseArgs({ args: rest, options: { ...common, ...payment } });
      const { destination, amount, "asset-code": assetCode, issuer } = values;
      if (!destination || !amount || (!!assetCode !== !!issuer)) return bad(help.request);
      const result = createTestnetPaymentRequest(destination, amount, assetCode && issuer ? { code: assetCode, issuer } : "XLM");
      if (!result.ok) return bad(result.message);
      return finish({
        status: "created", request: result.request,
        url: "https://feyo-silk.vercel.app/app/requests" + paymentRequestFragment(result.request),
      }, EXIT.ok);
    }

    const { values, positionals } = parseArgs({
      args: rest, options: { ...common, ...payment, source: { type: "string" } }, allowPositionals: true,
    });
    const { source, destination, amount, "asset-code": assetCode, issuer } = values;
    if (positionals.length !== 1 || !source || !destination || !amount || (!!assetCode !== !!issuer)) {
      return bad(help.verify);
    }
    const prepared = prepareTestnetPaymentVerification({
      transactionHash: positionals[0], source, destination, amount,
      assetType: assetCode ? "issued" : "native", assetCode: assetCode ?? "", issuer: issuer ?? "",
    });
    if (!prepared.ok) return finish({ status: "invalid_request", issues: prepared.issues }, EXIT.input);
    const result = await verifyTestnetPaymentWithTimeout(prepared.expected, {
      client: createTestnetHorizonVerificationClient(),
    });
    switch (result.status) {
      case "verified": return finish(result, EXIT.ok);
      case "failed": case "not_found": case "mismatched": return finish(result, EXIT.mismatch);
      case "invalid_request": return finish(result, EXIT.input);
      default: return finish(result, EXIT.unavailable);
    }
  } catch (error) {
    // Argument parser errors may contain the user's input; never print them.
    if (error instanceof Error && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS")) {
      return bad("Invalid arguments. Use the command's --help for supported options.");
    }
    return finish({ status: "unavailable", message: "Unable to complete the check." }, EXIT.unavailable);
  }
}

void main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(() => {
  print({ status: "unavailable", message: "Unable to complete the check." }, process.argv.includes("--json"));
  process.exitCode = EXIT.unavailable;
});
