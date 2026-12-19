import { test } from "node:test";
import assert from "node:assert/strict";
import { Asset, Keypair, StrKey, xdr, SorobanDataBuilder } from "@stellar/stellar-sdk";
import { buildContractTransfer, applyContractSimulation, decodeContractTransfer } from "../src/lib/stellar/contract-transfer";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
const input = { source: Keypair.random().publicKey(), destination: StrKey.encodeContract(new Uint8Array(32).fill(7)), asset: { type: "native" as const, code: "XLM" as const }, amount: "1.0000001" };
const raw = buildContractTransfer(input, "10", "100", 1800000000);
function simulation(tx = raw) {
  const operation = tx.operations[0];
  assert.ok(operation.type === "invokeHostFunction" && operation.func.type === "hostFunctionTypeInvokeContract");
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(operation.func.value), subInvocations: [] })
  });
  return { latestLedger: 100, minResourceFee: "200", transactionData: new SorobanDataBuilder().setResourceFee(200).build().toXDR("base64"),
    results: [{ xdr: xdr.ScVal.scvVoid().toXDR("base64"), auth: [auth.toXDR("base64")] }] };
}
test("SAC transfer derives exact Testnet ID and applies reviewed fee", () => {
  const result = applyContractSimulation(raw, input, simulation());
  assert.equal(result.contractId, Asset.native().contractId(STELLAR_TESTNET_PASSPHRASE));
  assert.equal(result.amountStroops, "10000001");
  assert.equal(result.resourceFee, "200");
  assert.equal(result.baseFee, "100");
});
test("SAC rejects excessive resource fee, changed intent or additional authorization", () => {
  const sim = simulation();
  assert.throws(() => applyContractSimulation(raw, input, { ...sim, minResourceFee: "1000001" }));
  assert.throws(() => applyContractSimulation(raw, { ...input, amount: "2" }, sim));
  assert.throws(() => applyContractSimulation(raw, input, { ...sim, results: [{ ...sim.results[0], auth: [...sim.results[0].auth, ...sim.results[0].auth] }] }));
});

test("issued SAC is derived from the exact code and issuer; wrong SAC or altered simulated authorization is refused", () => {
  const issuer = Keypair.random().publicKey();
  const issued = { ...input, asset: { type: "issued" as const, code: "USD", issuer } };
  const transaction = buildContractTransfer(issued, "10", "100", 1800000000);
  const sim = simulation(transaction);
  const preview = applyContractSimulation(transaction, issued, sim);
  const decoded = decodeContractTransfer(preview.unsignedXdr, issued.asset);
  assert.equal(decoded.contractId, new Asset("USD", issuer).contractId(STELLAR_TESTNET_PASSPHRASE));
  assert.deepEqual(decoded.asset, issued.asset);
  assert.throws(() => applyContractSimulation(transaction, issued, simulation(raw)), /authorization/);
  assert.throws(() => decodeContractTransfer(preview.unsignedXdr, { type: "issued", code: "USD", issuer: Keypair.random().publicKey() }), /changed/);
});
