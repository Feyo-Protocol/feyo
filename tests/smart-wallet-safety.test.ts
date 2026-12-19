import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Address, Keypair, Transaction, TransactionBuilder, SorobanDataBuilder, xdr } from "@stellar/stellar-sdk";
import { exportBackup, previewRestore, applyRestore } from "../src/lib/backup";
import { paymentAttemptStorageKey, extendedAttemptStorageKey, smartWalletAttemptStorageKey } from "../src/lib/stellar/attempt-keys";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import { deriveSmartAddress, previewSmartWalletDeployment, signSmartWalletDeployment, submitSmartWalletDeployment, verifySmartWalletCreation, readSmartWalletDeploymentHash, readSmartWalletDeploymentAttempt, SMART_WALLET_KEY, SMART_WALLET_WASM, WEBAUTHN_VERIFIER, WEBAUTHN_VERIFIER_WASM, type SmartWalletRecord } from "../src/lib/stellar/smart-wallet";
import type { WalletProvider } from "../src/wallet/types";

function fixture(t: TestContext) {
  const signer = Keypair.random(), payer = signer.publicKey();
  const record: SmartWalletRecord = { version: 1, network: "TESTNET", payer, credentialId: "AQIDBA", publicKey: "04" + "ab".repeat(64), rpId: "localhost", address: deriveSmartAddress(payer, "AQIDBA") };
  const values = new Map<string, string>([[SMART_WALLET_KEY, JSON.stringify(record)]]);
  const state = { posts: 0, signatures: 0, sent: "", failCache: false, threshold: 1, resultPatch: {} as Record<string, unknown>, duplicateInstance: false, instanceLedger: 101 };
  const storage: Storage = { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { if (state.failCache && key === SMART_WALLET_KEY + ".hash") throw Error("cache unavailable"); values.set(key, value); }, removeItem: key => { values.delete(key); }, clear: () => values.clear() };
  const locks = { request: async (_name: string, _options: unknown, work: () => Promise<unknown>) => work() } as unknown as LockManager;
  for (const [name, value] of [["navigator", { locks }], ["location", { hostname: "localhost" }]] as const) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, name, original); else Reflect.deleteProperty(globalThis, name); });
  }
  const signed = (envelope: string) => { const tx = TransactionBuilder.fromXDR(envelope, STELLAR_TESTNET_PASSPHRASE); assert.ok(tx instanceof Transaction); tx.sign(signer); return tx.toXDR(); };
  const resultXdr = new xdr.TransactionResult({ feeCharged: BigInt(1100), ext: xdr.TransactionResultExt.v0(), result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(new Uint8Array(32))))]) }).toXDR("base64");
  const instance = (key: string) => {
    const parsed = xdr.LedgerKey.fromXDR(key, "base64"); assert.equal(parsed.type, "contractData");
    if (parsed.type !== "contractData") throw Error("wrong fixture key");
    const address = Address.fromScAddress(parsed.value.contract).toString();
    const wasm = address === WEBAUTHN_VERIFIER ? WEBAUTHN_VERIFIER_WASM : SMART_WALLET_WASM;
    return { key, xdr: xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({ ext: xdr.ExtensionPoint.v0(), contract: new Address(address).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable: xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(Buffer.from(wasm, "hex"))), storage: [] })) })).toXDR("base64") };
  };
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).includes("horizon-testnet")) return Response.json({ account_id: payer, sequence: "100", thresholds: { med_threshold: state.threshold }, signers: [{ key: payer, weight: 1, type: "ed25519_public_key" }] });
    const req = JSON.parse(String(init?.body)); let result: unknown;
    if (req.method === "getLedgerEntries") {
      const entries = req.params.keys.map(instance); if (state.duplicateInstance) entries.push(entries[0]);
      result = { entries, latestLedger: state.instanceLedger };
    } else if (req.method === "simulateTransaction") {
      const tx = TransactionBuilder.fromXDR(req.params.transaction, STELLAR_TESTNET_PASSPHRASE); assert.ok(tx instanceof Transaction);
      const op = tx.operations[0]; assert.ok(op.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeCreateContractV2");
      const auth = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(op.func.value), subInvocations: [] }) });
      result = { latestLedger: 100, minResourceFee: "1000", transactionData: new SorobanDataBuilder().setResourceFee(1000).build().toXDR("base64"), results: [{ xdr: new Address(record.address).toScVal().toXDR("base64"), auth: [auth.toXDR("base64")] }] };
    } else if (req.method === "sendTransaction") {
      assert.equal(readSmartWalletDeploymentAttempt(storage, payer).status, "stored");
      state.posts++; state.sent = req.params.transaction; result = { status: "PENDING" };
    } else if (req.method === "getTransaction") {
      const tx = TransactionBuilder.fromXDR(state.sent, STELLAR_TESTNET_PASSPHRASE);
      result = { status: "SUCCESS", txHash: Buffer.from(tx.hash()).toString("hex"), ledger: 100, envelopeXdr: state.sent, resultXdr, ...state.resultPatch };
    } else throw Error("Unexpected fixture method");
    return Response.json({ jsonrpc: "2.0", id: 1, result });
  };
  const provider: WalletProvider = { isConnected: async () => ({ isConnected: true }), requestAccess: async () => ({ address: payer }), getAddress: async () => ({ address: payer }), getNetwork: async () => ({ network: "TESTNET", networkPassphrase: STELLAR_TESTNET_PASSPHRASE }), signTransaction: async (value: string) => { state.signatures++; return { signedTxXdr: signed(value), signerAddress: payer }; } };
  return { record, payer, values, storage, state, fetchImpl, signed, provider, locks };
}

test("deployment signing cancels a stalled confirmation and ignores late approval", async t => {
  const f = fixture(t), preview = await previewSmartWalletDeployment(f.record, f.fetchImpl);
  let release!: (value: boolean) => void, entered!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const controller = new AbortController();
  const request = signSmartWalletDeployment(preview, f.provider, () => { entered(); return new Promise(resolve => { release = resolve; }); }, true, controller.signal, f.fetchImpl);
  await reached; controller.abort(); await assert.rejects(request, /cancelled|timed out/); release(true);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(f.state.signatures, 0); assert.equal(f.state.posts, 0);
});
test("a changed fee-payer signer policy prevents another deployment signature", async t => {
  const f = fixture(t), preview = await previewSmartWalletDeployment(f.record, f.fetchImpl);
  f.state.threshold = 2;
  await assert.rejects(signSmartWalletDeployment(preview, f.provider, async () => true, true, undefined, f.fetchImpl));
  assert.equal(f.state.signatures, 0); assert.equal(f.state.posts, 0);
});
test("cancelled queued deployment lock ignores a late grant and cannot persist or send", async t => {
  const f = fixture(t), preview = await previewSmartWalletDeployment(f.record, f.fetchImpl);
  let grant!: () => void, entered!: () => void;
  const queued = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { grant = resolve; });
  const lock = f.locks as unknown as { request: (_name: string, _options: unknown, work: () => Promise<unknown>) => Promise<unknown> };
  let finished!: Promise<unknown>;
  lock.request = async (_name, _options, work) => { entered(); await gate; finished = work(); return finished; };
  const controller = new AbortController();
  const request = submitSmartWalletDeployment(preview, f.signed(preview.unsignedXdr), async () => true, f.storage, controller.signal, f.fetchImpl);
  await queued; controller.abort(); await assert.rejects(request, /cancelled|timed out/); grant();
  await new Promise(resolve => setTimeout(resolve, 0)); await assert.rejects(finished);
  assert.equal(f.state.posts, 0); assert.equal(f.storage.getItem(smartWalletAttemptStorageKey(f.payer)), null);
});
test("new unresolved records during confirmation block broadcast, including empty or extended records", async t => {
  const f = fixture(t), preview = await previewSmartWalletDeployment(f.record, f.fetchImpl), signed = f.signed(preview.unsignedXdr);
  for (const key of [paymentAttemptStorageKey(f.payer), extendedAttemptStorageKey(f.payer), smartWalletAttemptStorageKey(f.payer)]) {
    let calls = 0;
    await assert.rejects(submitSmartWalletDeployment(preview, signed, async () => { if (++calls === 2) f.values.set(key, ""); return true; }, f.storage, undefined, f.fetchImpl), /attempt changed|existing transaction/);
    assert.equal(f.state.posts, 0); assert.equal(f.values.get(key), ""); f.values.delete(key);
  }
});
test("changed public registration metadata cannot replace a reviewed constructor", async t => {
  const f = fixture(t), preview = await previewSmartWalletDeployment(f.record, f.fetchImpl);
  f.values.set(SMART_WALLET_KEY, JSON.stringify({ ...f.record, publicKey: "04" + "cd".repeat(64) }));
  await assert.rejects(submitSmartWalletDeployment(preview, f.signed(preview.unsignedXdr), async () => true, f.storage, undefined, f.fetchImpl), /constructor changed/);
  assert.equal(f.state.posts, 0);
});
test("cache write failure preserves and restores the original durable hash without broadcasting", async t => {
  const f = fixture(t), preview = await previewSmartWalletDeployment(f.record, f.fetchImpl); f.state.failCache = true;
  await assert.rejects(submitSmartWalletDeployment(preview, f.signed(preview.unsignedXdr), async () => true, f.storage, undefined, f.fetchImpl), /cache unavailable/);
  assert.equal(f.state.posts, 0); assert.equal(readSmartWalletDeploymentHash(f.storage, f.record), preview.hash);
  assert.equal(readSmartWalletDeploymentAttempt(f.storage, f.payer).status, "stored");
});
test("creation requires positive matching ledger/hash, successful operation result and unique current instances", async t => {
  const f = fixture(t), preview = await previewSmartWalletDeployment(f.record, f.fetchImpl); f.state.sent = f.signed(preview.unsignedXdr);
  assert.equal((await verifySmartWalletCreation(f.record, preview.hash, f.fetchImpl)).ledger, 100);
  for (const patch of [{ txHash: "0".repeat(64) }, { ledger: 0 }, { ledger: -1 }, { resultXdr: "" }]) {
    f.state.resultPatch = patch; await assert.rejects(verifySmartWalletCreation(f.record, preview.hash, f.fetchImpl));
  }
  f.state.resultPatch = {}; f.state.duplicateInstance = true; await assert.rejects(verifySmartWalletCreation(f.record, preview.hash, f.fetchImpl), /duplicate/);
  f.state.duplicateInstance = false; f.state.instanceLedger = 99; await assert.rejects(verifySmartWalletCreation(f.record, preview.hash, f.fetchImpl), /predates/);
});
test("public deployment attempt backups remain valid and cannot overwrite another transaction kind", async t => {
  const f = fixture(t), key = smartWalletAttemptStorageKey(f.payer);
  const raw = JSON.stringify({ version: 1, hash: "a".repeat(64), payer: f.payer, address: f.record.address }); f.values.set(key, raw);
  const file = await exportBackup(f.storage, "fixture-password-only");
  f.values.delete(key);
  const plan = await previewRestore(file, "fixture-password-only", f.storage);
  assert.equal(await applyRestore(plan, f.storage, f.locks), 1); assert.equal(f.storage.getItem(key), raw);
  f.values.delete(key); f.values.set(paymentAttemptStorageKey(f.payer), "unresolved");
  const blocked = await previewRestore(file, "fixture-password-only", f.storage);
  assert.equal(await applyRestore(blocked, f.storage, f.locks), 0); assert.equal(f.storage.getItem(key), null);
});
