import { Account, Address, Asset, Contract, nativeToScVal, scValToNative, Operation, StrKey, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import type { PaymentAsset } from "../payments/intent";
import { parsePaymentAmount } from "../payments/money";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_PASSPHRASE } from "./network";
import { limitedJson } from "../async/bounded";
import { ACCOUNT_RPC_URL } from "./rpc-accounts";

export const MAX_CONTRACT_RESOURCE_FEE = BigInt(1_000_000);
type Transfer = { source: string; destination: string; asset: PaymentAsset; amount: string };
function exactAsset(asset: PaymentAsset): Asset {
  return asset.type === "native" ? Asset.native() : new Asset(asset.code, asset.issuer);
}
function expectedDetails(input: Transfer) {
  const amount = parsePaymentAmount(input.amount);
  if (!amount.ok || !isValidStellarPublicKey(input.source) || !StrKey.isValidContract(input.destination)) throw Error("Invalid transfer intent");
  const asset = exactAsset(input.asset);
  const contract = asset.contractId(STELLAR_TESTNET_PASSPHRASE);
  const args = [new Address(input.source).toScVal(), new Address(input.destination).toScVal(), nativeToScVal(amount.value.minorUnits, { type: "i128" })];
  return { contract, args, amountStroops: amount.value.minorUnits.toString() };
}
export function buildContractTransfer(input: Transfer, sequence: string, baseFee: string, now: number) {
  const { contract, args } = expectedDetails(input);
  if (!/^\d{1,19}$/.test(sequence) || !/^\d{1,6}$/.test(baseFee) ||
      BigInt(baseFee) < BigInt(100) || BigInt(baseFee) > BigInt(100_000) ||
      !Number.isSafeInteger(now) || now < 1) throw Error("Invalid transaction context");
  return new TransactionBuilder(new Account(input.source, sequence), {
    fee: baseFee, networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    timebounds: { minTime: now, maxTime: now + 300 },
  }).addOperation(new Contract(contract).call("transfer", ...args)).build();
}
function checkTransfer(tx: Transaction, input: Transfer) {
  const expected = expectedDetails(input);
  const op = tx.operations[0];
  if (tx.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE || tx.source !== input.source ||
      tx.operations.length !== 1 || tx.memo.type !== "none" || tx.signatures.length !== 0 ||
      op.type !== "invokeHostFunction" || op.source !== undefined || op.func.type !== "hostFunctionTypeInvokeContract") throw Error("Unexpected transfer envelope");
  const invocation = op.func.value;
  if (Address.fromScAddress(invocation.contractAddress).toString() !== expected.contract ||
      invocation.functionName.toString() !== "transfer" || invocation.args.length !== expected.args.length ||
      invocation.args.some((arg, i) => arg.toXDR("base64") !== expected.args[i].toXDR("base64"))) throw Error("Transfer details changed");
  return { invocation, auth: op.auth ?? [], expected };
}
export function applyContractSimulation(raw: Transaction, input: Transfer, simulation: unknown) {
  const { invocation, auth, expected } = checkTransfer(raw, input);
  if (auth.length !== 0 || !simulation || typeof simulation !== "object") throw Error("Invalid simulation input");
  const sim = simulation as Record<string, unknown>;
  if (sim.error || sim.restorePreamble || !Number.isSafeInteger(sim.latestLedger) || Number(sim.latestLedger) < 1 ||
      typeof sim.minResourceFee !== "string" || !/^\d{1,12}$/.test(sim.minResourceFee) ||
      typeof sim.transactionData !== "string" || !Array.isArray(sim.results) || sim.results.length !== 1) throw Error("Malformed contract simulation");
  const fee = BigInt(sim.minResourceFee);
  if (fee < BigInt(0) || fee > MAX_CONTRACT_RESOURCE_FEE) throw Error("Resource fee exceeds limit");
  const data = xdr.SorobanTransactionData.fromXDR(sim.transactionData, "base64");
  if (BigInt(data.resourceFee.toString()) !== fee) throw Error("Resource fee mismatch");
  const result = sim.results[0];
  if (!result || !Array.isArray(result.auth) || result.auth.length !== 1 ||
      typeof result.xdr !== "string" || xdr.ScVal.fromXDR(result.xdr, "base64").type !== "scvVoid") throw Error("Unexpected transfer simulation result");
  const entries = result.auth.map((value: unknown) => {
    if (typeof value !== "string") throw Error("Malformed authorization");
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(value, "base64");
    const root = entry.rootInvocation;
    if (entry.credentials.type !== "sorobanCredentialsSourceAccount" ||
        root.function.type !== "sorobanAuthorizedFunctionTypeContractFn" ||
        root.function.value.toXDR("base64") !== invocation.toXDR("base64") ||
        root.subInvocations.length !== 0) throw Error("Unexpected authorization request");
    return entry;
  });
  const op = raw.operations[0];
  if (op.type !== "invokeHostFunction") throw Error("Unexpected operation");
  const final = TransactionBuilder.cloneFrom(raw, { fee: raw.fee, sorobanData: data, networkPassphrase: STELLAR_TESTNET_PASSPHRASE })
    .clearOperations().addOperation(Operation.invokeHostFunction({ func: op.func, auth: entries })).build();
  const decoded = TransactionBuilder.fromXDR(final.toXDR(), STELLAR_TESTNET_PASSPHRASE);
  if (!(decoded instanceof Transaction) || decoded.sequence !== raw.sequence ||
      decoded.timeBounds?.maxTime !== raw.timeBounds?.maxTime || decoded.timeBounds?.minTime !== raw.timeBounds?.minTime ||
      BigInt(decoded.fee) !== BigInt(raw.fee) + fee) throw Error("Simulation changed transaction context");
  checkTransfer(decoded, input);
  return { unsignedXdr: decoded.toXDR(), contractId: expected.contract, amountStroops: expected.amountStroops, baseFee: raw.fee, resourceFee: fee.toString(), ledger: Number(sim.latestLedger) };
}
export async function simulateContractTransfer(raw: Transaction, input: Transfer, fetchImpl: typeof fetch = fetch, signal?: AbortSignal) {
  checkTransfer(raw, input);
  const response = await fetchImpl(ACCOUNT_RPC_URL, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal, cache: "no-store",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: { transaction: raw.toXDR() } }),
  });
  if (!response.ok) throw Error("Simulation unavailable");
  const body = await limitedJson(response, signal ?? new AbortController().signal);
  if (!body || typeof body !== "object" || !("jsonrpc" in body) || !("id" in body) || !("result" in body) || body.jsonrpc !== "2.0" || body.id !== 1 || ("error" in body && body.error)) throw Error("Simulation refused");
  return applyContractSimulation(raw, input, body.result);
}

/** Decode the reviewed simulated envelope, independently binding asset identity to the derived SAC. */
export function decodeContractTransfer(unsignedXdr: string, asset: PaymentAsset) {
  if (typeof unsignedXdr !== "string" || unsignedXdr.length > 30_000) throw Error("Invalid contract envelope");
  const tx = TransactionBuilder.fromXDR(unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  if (!(tx instanceof Transaction) || tx.toXDR() !== unsignedXdr || !tx.timeBounds || tx.signatures.length || tx.operations.length !== 1) throw Error("Invalid contract envelope");
  const op = tx.operations[0];
  if (op.type !== "invokeHostFunction" || op.func.type !== "hostFunctionTypeInvokeContract") throw Error("Invalid invocation");
  const args = op.func.value.args;
  if (args.length !== 3 || args[0].type !== "scvAddress" || args[1].type !== "scvAddress" || args[2].type !== "scvI128") throw Error("Invalid transfer arguments");
  const source = Address.fromScVal(args[0]).toString();
  const destination = Address.fromScVal(args[1]).toString();
  const stroops = BigInt(String(scValToNative(args[2])));
  if (stroops <= BigInt(0) || stroops > BigInt("9223372036854775807")) throw Error("Invalid transfer amount");
  const digits = stroops.toString().padStart(8, "0");
  const amount = digits.slice(0, -7) + "." + digits.slice(-7);
  const checked = checkTransfer(tx, { source, destination, asset, amount });
  const envelope = tx.toEnvelope();
  if (envelope.type !== "envelopeTypeTx" || envelope.value.tx.ext.type !== "sorobanData" || envelope.value.tx.cond.type !== "precondTime") throw Error("Missing simulated resource data");
  const resourceFee = BigInt(envelope.value.tx.ext.value.resourceFee.toString());
  const baseFee = BigInt(tx.fee) - resourceFee;
  if (baseFee < BigInt(100) || baseFee > BigInt(100_000) || resourceFee < BigInt(0) || resourceFee > MAX_CONTRACT_RESOURCE_FEE ||
      BigInt(tx.timeBounds.maxTime) - BigInt(tx.timeBounds.minTime) !== BigInt(300) || checked.auth.length !== 1) throw Error("Invalid fee, time bound or authorization");
  const authorization = checked.auth[0];
  if (authorization.credentials.type !== "sorobanCredentialsSourceAccount" ||
      authorization.rootInvocation.function.type !== "sorobanAuthorizedFunctionTypeContractFn" ||
      authorization.rootInvocation.function.value.toXDR("base64") !== checked.invocation.toXDR("base64") ||
      authorization.rootInvocation.subInvocations.length !== 0) throw Error("Unexpected authorization");
  return { source, destination, asset, amount, amountStroops: stroops.toString(), feeStroops: tx.fee,
    baseFee: baseFee.toString(), resourceFee: resourceFee.toString(), contractId: checked.expected.contract,
    sequence: tx.sequence, minTime: tx.timeBounds.minTime, maxTime: tx.timeBounds.maxTime };
}
