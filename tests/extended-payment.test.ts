import { test } from "node:test";
import assert from "node:assert/strict";
import { Account, Address, Asset, Keypair, Operation, StrKey, Transaction, TransactionBuilder, SorobanDataBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { buildContractTransfer, applyContractSimulation } from "../src/lib/stellar/contract-transfer";
import { summarizePackage, importSigningPackage, exportSigningPackage, persistExtendedAttempt, readExtendedAttempt, collectExtendedSignatures, submitExtended, checkContractResult, type ExtendedPackage } from "../src/lib/stellar/extended-payment";
import { STELLAR_TESTNET_PASSPHRASE as passphrase } from "../src/lib/stellar/network";
const keys = [Keypair.random(), Keypair.random(), Keypair.random()];
const source = keys[0].publicKey(), destination = keys[2].publicKey();
const asset = { type: "native", code: "XLM" } as const;
const now = () => 1800000000000;
const sec = BigInt(now() / 1000);
const account = { account_id: source, sequence: "10", thresholds: { med_threshold: 2 }, signers: keys.map(k => ({ key: k.publicKey(), weight: 1, type: "ed25519_public_key" })) };
const unsignedXdr = new TransactionBuilder(new Account(source, "10"), { fee: "100", networkPassphrase: passphrase, timebounds: { minTime: Number(sec), maxTime: Number(sec) + 3600 } }).addOperation(Operation.payment({ destination, asset: Asset.native(), amount: "0.1" })).build().toXDR();
const shared: ExtendedPackage = { kind: "shared", unsignedXdr, asset };
function sign(pkg: ExtendedPackage, key: Keypair) {
  const tx = TransactionBuilder.fromXDR(pkg.unsignedXdr, passphrase);
  assert.ok(tx instanceof Transaction); tx.sign(key); return tx.toXDR();
}
function store() {
  const values = new Map<string, string>();
  return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
}
const lock = async <T>(_name: string, work: () => Promise<T>) => work();
const response = (body: unknown, status = 200) => Response.json(body, { status });
test("shared package ignores copied summary, enforces threshold, refreshes policy, and verifies independently", async () => {
  const exported = JSON.parse(exportSigningPackage(shared, sec));
  exported.summary.destination = source;
  assert.equal(summarizePackage(importSigningPackage(JSON.stringify(exported), sec), sec).destination, destination);
  const a = sign(shared, keys[0]), b = sign(shared, keys[1]);
  const storage = store();
  let current = account, posts = 0, hash = "";
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === "/accounts/" + source) return response(current);
    if (path === "/accounts/" + destination) return response({ account_id: destination, data: {} });
    if (init?.method === "POST") { posts++; const tx = TransactionBuilder.fromXDR(new URLSearchParams(String(init.body)).get("tx")!, passphrase); hash = Buffer.from(tx.hash()).toString("hex"); return response({ hash }); }
    if (!hash) return response({}, 404);
    if (path.endsWith("/operations")) return response({ _embedded: { records: [{ id: "1", transaction_hash: hash, transaction_successful: true, type: "payment", source_account: source, from: source, to: destination, amount: "0.1000000", asset_type: "native" }] } });
    return response({ hash, ledger: 100, successful: true, created_at: new Date(now()).toISOString(), source_account: source, operation_count: 1 });
  };
  const options = { now, fetchImpl, storage, lock, signer: source, confirmWallet: async () => true };
  assert.equal((await collectExtendedSignatures(shared, [a], options)).ready, false);
  await assert.rejects(persistExtendedAttempt(shared, [a], options), /threshold/);
  await assert.rejects(collectExtendedSignatures(shared, [a, a], options), /duplicate/);
  await assert.rejects(collectExtendedSignatures(shared, [sign(shared, Keypair.random())], options), /unknown/);
  const saved = await persistExtendedAttempt(shared, [b, a], options);
  assert.equal(readExtendedAttempt(storage, source).status, "stored");
  assert.equal(posts, 0);
  const different = new TransactionBuilder(new Account(source, "10"), { fee: "100", networkPassphrase: passphrase, timebounds: { minTime: Number(sec), maxTime: Number(sec) + 3600 } }).addOperation(Operation.payment({ destination, asset: Asset.native(), amount: "0.2" })).build().toXDR();
  await assert.rejects(collectExtendedSignatures(shared, [sign({ ...shared, unsignedXdr: different }, keys[0])], options), /another transaction/);
  current = { ...account, signers: [account.signers[0], account.signers[2]] };
  await assert.rejects(submitExtended(saved, options), /signature/);
  assert.equal(posts, 0);
  current = account;
  const outcome = await submitExtended(saved, options);
  assert.equal(outcome.status, "verified");
  assert.equal(posts, 1);
  assert.equal((await submitExtended(saved, options)).status, "verified");
  assert.equal(posts, 1);
});
test("contract simulated envelope and independent event evidence must match exact reviewed transfer", async () => {
  const contract = StrKey.encodeContract(new Uint8Array(32).fill(7));
  const input = { source, destination: contract, asset, amount: "0.1" };
  const raw = buildContractTransfer(input, "10", "100", Number(sec));
  const op = raw.operations[0];
  assert.ok(op.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract");
  const auth = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(op.func.value), subInvocations: [] }) });
  const simulation = { latestLedger: 100, minResourceFee: "200", transactionData: new SorobanDataBuilder().setResourceFee(200).build().toXDR("base64"), results: [{ xdr: xdr.ScVal.scvVoid().toXDR("base64"), auth: [auth.toXDR("base64")] }] };
  const pkg: ExtendedPackage = { kind: "contract", asset, unsignedXdr: applyContractSimulation(raw, input, simulation).unsignedXdr };
  const summary = summarizePackage(pkg, sec);
  assert.equal(summary.destination, contract); assert.equal(summary.feeStroops, "300");
  assert.throws(() => summarizePackage({ ...pkg, asset: { type: "issued", code: "USD", issuer: source } }, sec), /changed/);
  const storage = store();
  const single = { ...account, thresholds: { med_threshold: 1 }, signers: [account.signers[0]] };
  const saved = await persistExtendedAttempt(pkg, [sign(pkg, keys[0])], { now, lock, storage, fetchImpl: async () => response(single) });
  const extension = xdr.ExtensionPoint.v0();
  const resultXdr = new xdr.TransactionResult({ feeCharged: BigInt(300), ext: xdr.TransactionResultExt.v0(), result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(new Uint8Array(32))))]) }).toXDR("base64");
  const meta = (amount: bigint, dest = contract, sac = Asset.native().contractId(passphrase)) => xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({ ext: extension, txChangesBefore: [], txChangesAfter: [], sorobanMeta: null, events: [], diagnosticEvents: [], operations: [new xdr.OperationMetaV2({ ext: extension, changes: [], events: [new xdr.ContractEvent({ ext: extension, contractId: new xdr.ContractId(StrKey.decodeContract(sac)), type: xdr.ContractEventType.contract, body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics: [nativeToScVal("transfer", { type: "symbol" }), new Address(source).toScVal(), new Address(dest).toScVal(), nativeToScVal("native", { type: "string" })], data: nativeToScVal(amount, { type: "i128" }) })) })] })] })).toXDR("base64");
  const evidence = { status: "SUCCESS", txHash: saved.transactionHash, ledger: 100, envelopeXdr: saved.signedXdr, resultXdr, resultMetaXdr: meta(BigInt(1000000)) };
  assert.equal(checkContractResult(saved, evidence).status, "verified");
  assert.equal(checkContractResult(saved, { ...evidence, resultMetaXdr: meta(BigInt(1)) }).status, "mismatched");
  assert.equal(checkContractResult(saved, { ...evidence, resultMetaXdr: meta(BigInt(1000000), destination) }).status, "mismatched");
  assert.equal(checkContractResult(saved, { ...evidence, resultMetaXdr: meta(BigInt(1000000), contract, contract) }).status, "mismatched");
  assert.throws(() => checkContractResult(saved, { ...evidence, txHash: "0".repeat(64) }));
  const missing = { status: "NOT_FOUND", txHash: saved.transactionHash, oldestLedger: 10, latestLedger: 100, oldestLedgerCloseTime: Number(sec) - 1, latestLedgerCloseTime: Number(sec) + 301 };
  assert.equal(checkContractResult(saved, missing).status, "expired");
  assert.equal(checkContractResult(saved, { ...missing, oldestLedgerCloseTime: Number(sec) + 1 }).status, "pending");
  let sent = false;
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).includes("horizon")) return response(single);
    const req = JSON.parse(String(init?.body));
    if (req.method === "sendTransaction") { sent = true; assert.equal(req.params.transaction, saved.signedXdr); return response({ jsonrpc: "2.0", id: 1, result: { status: "PENDING" } }); }
    return response({ jsonrpc: "2.0", id: 1, result: sent ? evidence : { status: "NOT_FOUND" } });
  };
  assert.equal((await submitExtended(saved, { now, lock, storage, signer: source, confirmWallet: async () => true, fetchImpl })).status, "verified");
});
