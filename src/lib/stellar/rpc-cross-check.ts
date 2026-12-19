import {
  FeeBumpTransaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { parsePaymentAmount } from "../payments/money";
import { isValidStellarDestinationAddress, isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_PASSPHRASE } from "./network";
import type { VerifiedTestnetPaymentEvidence } from "./payment-verification";

type Field =
  | "hash"
  | "source"
  | "destination"
  | "amount"
  | "asset"
  | "success"
  | "ledger"
  | "operation type";
export type RpcComparison =
  | { status: "confirmed" | "unavailable" | "malformed" | "cancelled" }
  | { status: "not_available"; outsideHistory: boolean }
  | { status: "conflict"; fields: Field[] };

type Expected = Pick<
  VerifiedTestnetPaymentEvidence,
  | "transactionHash"
  | "ledger"
  | "source"
  | "destination"
  | "asset"
  | "amountStroops"
>;
const malformed = { status: "malformed" } as const;
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

function compare(expected: Expected, value: unknown): RpcComparison {
  if (!value || typeof value !== "object") return malformed;
  const data = value as Record<string, unknown>;
  if (
    typeof data.oldestLedger !== "number" ||
    !Number.isSafeInteger(data.oldestLedger) ||
    data.oldestLedger < 1
  )
    return malformed;
  if (data.status === "NOT_FOUND")
    return {
      status: "not_available",
      outsideHistory: expected.ledger < data.oldestLedger,
    };
  if (
    (data.status !== "SUCCESS" && data.status !== "FAILED") ||
    typeof data.ledger !== "number" ||
    !Number.isSafeInteger(data.ledger) ||
    data.ledger < 1 ||
    typeof data.txHash !== "string" ||
    !/^[a-f0-9]{64}$/i.test(data.txHash) ||
    typeof data.envelopeXdr !== "string" ||
    typeof data.resultXdr !== "string"
  )
    return malformed;
  const outer = TransactionBuilder.fromXDR(
    data.envelopeXdr,
    STELLAR_TESTNET_PASSPHRASE,
  );
  const result = xdr.TransactionResult.fromXDR(data.resultXdr, "base64").result;
  const bump = outer instanceof FeeBumpTransaction;
  if (data.feeBump !== undefined && data.feeBump !== bump) return malformed;
  const tx = bump ? outer.innerTransaction : outer;
  const fields: Field[] = [];
  if (
    hex(outer.hash()) !== expected.transactionHash ||
    data.txHash.toLowerCase() !== expected.transactionHash
  )
    fields.push("hash");
  if (data.ledger !== expected.ledger) fields.push("ledger");
  if (
    result.type === "txFeeBumpInnerSuccess" ||
    result.type === "txFeeBumpInnerFailed"
  ) {
    if (
      !bump ||
      hex(result.innerResultPair.transactionHash.toBytes()) !== hex(tx.hash())
    )
      return malformed;
  }
  const inner =
    result.type === "txFeeBumpInnerSuccess"
      ? result.innerResultPair.result.result
      : result;
  const success =
    inner.type === "txSuccess" &&
    (!bump || result.type === "txFeeBumpInnerSuccess");
  if (!success || data.status !== "SUCCESS") fields.push("success");
  if (
    success &&
    inner.type === "txSuccess" &&
    inner.results.length !== tx.operations.length
  )
    return malformed;
  if (!isValidStellarPublicKey(tx.source)) return malformed;

  // As with Horizon, all fields must match on the same payment operation.
  let closest: Field[] = ["operation type"];
  let found = false;
  for (const [index, op] of tx.operations.entries()) {
    if (op.type !== "payment") continue;
    if (success && inner.type === "txSuccess") {
      const entry = inner.results[index];
      if (
        entry.type !== "opInner" ||
        entry.tr.type !== "payment" ||
        entry.tr.paymentResult.type !== "paymentSuccess"
      )
        return malformed;
    }
    const source = op.source ?? tx.source;
    const amount = parsePaymentAmount(op.amount);
    if (
      !isValidStellarPublicKey(source) ||
      !isValidStellarDestinationAddress(op.destination) ||
      !amount.ok
    )
      return malformed;
    const different: Field[] = [];
    if (source !== expected.source) different.push("source");
    if (op.destination !== expected.destination) different.push("destination");
    if (amount.value.minorUnits.toString() !== expected.amountStroops)
      different.push("amount");
    if (
      expected.asset.type === "native"
        ? !op.asset.isNative()
        : op.asset.isNative() ||
          expected.asset.code !== op.asset.code ||
          expected.asset.issuer !== op.asset.issuer
    )
      different.push("asset");
    if (!found || different.length < closest.length) closest = different;
    found = true;
  }
  fields.push(...closest);
  return fields.length
    ? { status: "conflict", fields }
    : { status: "confirmed" };
}

export async function crossCheckPayment(
  expected: Expected,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<RpcComparison> {
  if (signal.aborted) return { status: "cancelled" };
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  // A transport or response reader can ignore abort. Release the caller even
  // if it never settles, and discard any late response before decoding XDR.
  let stop: () => void;
  const interrupted = new Promise<RpcComparison>((resolve) => {
    stop = () => resolve({ status: signal.aborted ? "cancelled" : "unavailable" });
    bounded.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([interrupted, readRpc(expected, bounded, fetchImpl)]);
  } finally {
    bounded.removeEventListener("abort", stop!);
  }
}

async function readRpc(
  expected: Expected,
  bounded: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<RpcComparison> {
  try {
    const response = await fetchImpl("https://soroban-testnet.stellar.org", {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: bounded,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: { hash: expected.transactionHash },
      }),
    });
    if (bounded.aborted || !response.ok) return { status: "unavailable" };
    const body = await response.json();
    if (bounded.aborted || body?.error) return { status: "unavailable" };
    if (body?.jsonrpc !== "2.0" || body.id !== 1) return malformed;
    try {
      return compare(expected, body.result);
    } catch {
      return malformed;
    }
  } catch (error) {
    return error instanceof SyntaxError ? malformed : { status: "unavailable" };
  }
}
