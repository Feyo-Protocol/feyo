import { paymentSignerError } from "./signers";
import { Account, Address, Asset, Contract, hash, Keypair, Operation, StrKey, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { ACCOUNT_RPC_URL } from "./rpc-accounts";
import { STELLAR_TESTNET_PASSPHRASE, STELLAR_TESTNET_HORIZON_URL } from "./network";
import { limitedJson, withDeadline } from "../async/bounded";
import { hasOtherTestnetAttempt, smartWalletAttemptStorageKey } from "./attempt-keys";
import type { WalletProvider } from "../../wallet/types";

export const SMART_WALLET_WASM = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
export const WEBAUTHN_VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
export const WEBAUTHN_VERIFIER_WASM = "e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76";
export const SMART_WALLET_KEY = "feyo.testnet.passkey-wallet.v1";
export const MAX_DEPLOYMENT_FEE = 1_000_000;

export type SmartWalletDeploymentAttempt = { version: 1; hash: string; address: string; payer: string };
export function readSmartWalletDeploymentAttempt(storage: Pick<Storage, "getItem">, payer: string) {
  try {
    const raw = storage.getItem(smartWalletAttemptStorageKey(payer));
    if (raw === null) return { status: "empty" as const };
    if (raw.length > 2_000) throw Error("Invalid deployment record");
    const a = JSON.parse(raw) as SmartWalletDeploymentAttempt;
    if (Object.keys(a).length !== 4 || !Object.keys(a).every(key => ["version", "hash", "address", "payer"].includes(key)) || a.version !== 1 || a.payer !== payer || !StrKey.isValidEd25519PublicKey(a.payer) ||
        !StrKey.isValidContract(a.address) || !/^[0-9a-f]{64}$/.test(a.hash)) throw Error("Invalid deployment record");
    return { status: "stored" as const, attempt: { version: 1 as const, hash: a.hash, address: a.address, payer: a.payer } };
  } catch { return { status: "invalid" as const }; }
}
export function readSmartWalletDeploymentHash(storage: Pick<Storage, "getItem">, record: SmartWalletRecord) {
  const attempt = readSmartWalletDeploymentAttempt(storage, record.payer);
  if (attempt.status === "invalid") throw Error("Saved deployment attempt is invalid; preserve it.");
  if (attempt.status === "stored") {
    if (attempt.attempt.address !== record.address) throw Error("Saved deployment belongs to another wallet; preserve it.");
    return attempt.attempt.hash;
  }
  const cached = storage.getItem(SMART_WALLET_KEY + ".hash") ?? "";
  if (cached && !/^[0-9a-f]{64}$/.test(cached)) throw Error("Invalid cached deployment hash");
  return cached;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const fromHex = (value: string) => Uint8Array.from(value.match(/.{2}/g) ?? [], b => parseInt(b, 16));
export type PublicPasskey = { credentialId: string; publicKey: string };
export type SmartWalletRecord = PublicPasskey & { version: 1; network: "TESTNET"; payer: string; address: string; rpId: string };
export type DeploymentPreview = { unsignedXdr: string; address: string; payer: string; baseFee: string; resourceFee: string; hash: string; minTime: string; maxTime: string };
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
function credentialBytes(id: string) {
  if (!/^[A-Za-z0-9_-]{2,1400}$/.test(id)) throw Error("Invalid public credential ID");
  const bytes = Uint8Array.from(atob(id.replaceAll("-", "+").replaceAll("_", "/")), x => x.charCodeAt(0));
  if (!bytes.length || b64url(bytes) !== id) throw Error("Invalid credential encoding");
  return bytes;
}
export function deriveSmartAddress(payer: string, credentialId: string) {
  if (!StrKey.isValidEd25519PublicKey(payer)) throw Error("Connect a Testnet G-account");
  const preimage = xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({
    address: new Address(payer).toScAddress(), salt: hash(credentialBytes(credentialId)),
  }));
  return StrKey.encodeContract(hash(xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(new TextEncoder().encode(STELLAR_TESTNET_PASSPHRASE)), contractIdPreimage: preimage,
  })).toXdr()));
}
export function parseSmartWallet(value: unknown, rpId: string): SmartWalletRecord {
  const r = value as SmartWalletRecord;
  if (!r || r.version !== 1 || r.network !== "TESTNET" || r.rpId !== rpId ||
      typeof r.publicKey !== "string" || !/^04[0-9a-f]{128}$/.test(r.publicKey) ||
      typeof r.credentialId !== "string" || typeof r.payer !== "string" || r.address !== deriveSmartAddress(r.payer, r.credentialId))
    throw Error("Invalid saved public wallet metadata");
  return { version: 1, network: "TESTNET", payer: r.payer, address: r.address, credentialId: r.credentialId, publicKey: r.publicKey, rpId };
}
async function registerPasskey(payer: string, signal: AbortSignal): Promise<SmartWalletRecord> {
  if (!StrKey.isValidEd25519PublicKey(payer) || signal.aborted) throw Error("Valid active Testnet payer required");
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials?.create) throw Error("Passkeys are unsupported in this browser or context.");
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const credential = await navigator.credentials.create({ signal, publicKey: {
    challenge, rp: { name: "Feyo Testnet", id: location.hostname },
    user: { id: crypto.getRandomValues(new Uint8Array(32)), name: "Feyo Testnet wallet", displayName: "Feyo Testnet wallet" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }], timeout: 60_000,
    authenticatorSelection: { residentKey: "required", userVerification: "required" }, attestation: "none",
  } });
  if (signal.aborted) throw Error("Passkey registration cancelled");
  if (!(credential instanceof PublicKeyCredential) || !(credential.response instanceof AuthenticatorAttestationResponse)) throw Error("Passkey registration was cancelled or failed.");
  const response = credential.response, pub = response.getPublicKey?.();
  if (!pub || response.getPublicKeyAlgorithm() !== -7) throw Error("Authenticator did not return a supported P-256 public key.");
  const client = JSON.parse(new TextDecoder().decode(response.clientDataJSON));
  const auth = new Uint8Array(response.getAuthenticatorData());
  const rpHash = hash(new TextEncoder().encode(location.hostname));
  if (client.type !== "webauthn.create" || client.origin !== location.origin || client.challenge !== b64url(challenge) ||
      auth.length < 37 || hex(auth.slice(0,32)) !== hex(rpHash) || (auth[32] & 5) !== 5) throw Error("Passkey registration could not be verified.");
  const key = await crypto.subtle.importKey("spki", pub, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
  const publicKey = hex(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
  const credentialId = b64url(new Uint8Array(credential.rawId));
  return parseSmartWallet({ version: 1, network: "TESTNET", payer, address: deriveSmartAddress(payer, credentialId), credentialId, publicKey, rpId: location.hostname }, location.hostname);
}
export function registerPublicPasskey(payer: string, signal?: AbortSignal) {
  return withDeadline(active => registerPasskey(payer, active), { signal, timeoutMs: 30_000 });
}
export function passkeyError(error: unknown) {
  if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError")) return "Passkey prompt cancelled or timed out; no wallet deployed.";
  if (error instanceof DOMException && (error.name === "NotSupportedError" || error.name === "SecurityError")) return "Passkeys are unsupported in this browser or security context.";
  return error instanceof Error && error.message.startsWith("Passkeys are unsupported") ? error.message : "Passkey setup failed. No wallet deployment was performed.";
}
export function parseSacBalance(value: string) {
  const sc = xdr.ScVal.fromXDR(value, "base64");
  if (sc.type !== "scvI128") throw Error("Unexpected XLM SAC balance result");
  const n = (BigInt(sc.value.hi.toString()) << BigInt(64)) + BigInt(sc.value.lo.toString());
  if (n < BigInt(0) || n > BigInt("9223372036854775807")) throw Error("Invalid XLM balance");
  return (n / BigInt(10_000_000)).toString() + "." + (n % BigInt(10_000_000)).toString().padStart(7, "0");
}
async function rpc(method: string, params: object, signal: AbortSignal, fetchImpl: typeof fetch) {
  const response = await fetchImpl(ACCOUNT_RPC_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), cache: "no-store", redirect: "error", signal });
  if (!response.ok) throw Error("Testnet RPC unavailable");
  const body = await limitedJson(response, signal, 2_000_000) as { jsonrpc?: string; id?: number; error?: unknown; result?: Record<string, unknown> };
  if (body.jsonrpc !== "2.0" || body.id !== 1 || body.error || !body.result || typeof body.result !== "object" || Array.isArray(body.result)) throw Error("Invalid RPC response");
  return body.result;
}
export async function readSmartWalletBalance(record: SmartWalletRecord, fetchImpl: typeof fetch = fetch, signal?: AbortSignal) {
  record = parseSmartWallet(record, record.rpId);
  return withDeadline(async active => {
    const tx = new TransactionBuilder(new Account(record.payer, "0"), { fee: "100", networkPassphrase: STELLAR_TESTNET_PASSPHRASE })
      .addOperation(new Contract(Asset.native().contractId(STELLAR_TESTNET_PASSPHRASE)).call("balance", new Address(record.address).toScVal())).setTimeout(30).build();
    const result = await rpc("simulateTransaction", { transaction: tx.toXDR() }, active, fetchImpl);
    if (result.error || result.restorePreamble || !Number.isSafeInteger(result.latestLedger) || Number(result.latestLedger) < 1 || !Array.isArray(result.results) || result.results.length !== 1 || typeof result.results[0]?.xdr !== "string" || result.results[0].auth?.length !== 0) throw Error("XLM SAC balance could not be read");
    return parseSacBalance(result.results[0].xdr);
  }, { signal });
}
/** No kit-managed deployer key is instantiated. Only the public signer helper is used. */
export async function buildSmartWalletDeployment(record: SmartWalletRecord, sequence: string, now: number) {
  record = parseSmartWallet(record, record.rpId);
  const { createWebAuthnSigner, signerToScVal } = await import("smart-account-kit");
  const encodedSigner = signerToScVal(createWebAuthnSigner(WEBAUTHN_VERIFIER, fromHex(record.publicKey), record.credentialId));
  // Normalize the package boundary: ESM and CommonJS SDK wrappers have distinct identities.
  const signer = xdr.ScVal.fromXDR(encodedSigner.toXDR("base64"), "base64");
  return new TransactionBuilder(new Account(record.payer, sequence), { fee: "100", networkPassphrase: STELLAR_TESTNET_PASSPHRASE, timebounds: { minTime: now, maxTime: now + 300 } })
    .addOperation(Operation.createCustomContract({ address: new Address(record.payer), wasmHash: fromHex(SMART_WALLET_WASM), salt: hash(credentialBytes(record.credentialId)), constructorArgs: [xdr.ScVal.scvVec([signer]), xdr.ScVal.scvMap([])] })).build();
}
function contractInstanceKey(address: string) {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(address).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent,
  })).toXDR("base64");
}
function requireInstance(entries: unknown, address: string, wasm: string) {
  if (!Array.isArray(entries)) throw Error("Contract instance unavailable");
  const matching = entries.filter(e => e?.key === contractInstanceKey(address));
  if (matching.length !== 1) throw Error("Missing or duplicate instance ledger entry");
  const row = matching[0];
  if (!row || typeof row.xdr !== "string") throw Error("Missing exact instance ledger entry");
  const entry = xdr.LedgerEntryData.fromXDR(row.xdr, "base64");
  if (entry.type !== "contractData" || Address.fromScAddress(entry.value.contract).toString() !== address ||
      entry.value.durability.name !== "persistent" || entry.value.key.type !== "scvLedgerKeyContractInstance" || entry.value.val.type !== "scvContractInstance" ||
      entry.value.val.value.executable.type !== "contractExecutableWasm" ||
      hex(entry.value.val.value.executable.value.toBytes()) !== wasm) throw Error("Contract instance WASM identity mismatch");
}
async function checkVerifier(signal: AbortSignal, fetchImpl: typeof fetch) {
  const found = await rpc("getLedgerEntries", { keys: [contractInstanceKey(WEBAUTHN_VERIFIER)] }, signal, fetchImpl);
  if (!Number.isSafeInteger(found.latestLedger) || Number(found.latestLedger) < 1) throw Error("Invalid verifier snapshot ledger");
  requireInstance(found.entries, WEBAUTHN_VERIFIER, WEBAUTHN_VERIFIER_WASM);
}
export async function previewSmartWalletDeployment(record: SmartWalletRecord, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<DeploymentPreview> {
  record = parseSmartWallet(record, record.rpId);
  return withDeadline(async active => {
    const account = await fetchImpl(STELLAR_TESTNET_HORIZON_URL + "/accounts/" + record.payer, { cache: "no-store", redirect: "error", signal: active });
    if (!account.ok) throw Error("Fee payer account unavailable");
    const data = await limitedJson(account, active) as { account_id?: string; sequence?: string };
    if (paymentSignerError(data, record.payer) || data.account_id !== record.payer || typeof data.sequence !== "string" || !/^\d{1,19}$/.test(data.sequence)) throw Error("Invalid fee-payer sequence");
    await checkVerifier(active, fetchImpl);
    const raw = await buildSmartWalletDeployment(record, data.sequence, Math.floor(Date.now()/1000));
    const sim = await rpc("simulateTransaction", { transaction: raw.toXDR() }, active, fetchImpl);
    const op = raw.operations[0];
    if (op.type !== "invokeHostFunction" || op.func.type !== "hostFunctionTypeCreateContractV2" || sim.error || sim.restorePreamble ||
        !Number.isSafeInteger(sim.latestLedger) || Number(sim.latestLedger) < 1 ||
        typeof sim.minResourceFee !== "string" || !/^\d{1,12}$/.test(sim.minResourceFee) || BigInt(sim.minResourceFee) > BigInt(MAX_DEPLOYMENT_FEE) ||
        typeof sim.transactionData !== "string" || !Array.isArray(sim.results) || sim.results.length !== 1) throw Error("Deployment simulation refused");
    const resource = xdr.SorobanTransactionData.fromXDR(sim.transactionData, "base64");
    if (resource.resourceFee.toString() !== sim.minResourceFee) throw Error("Deployment resource fee mismatch");
    const result = sim.results[0];
    const returned = xdr.ScVal.fromXDR(result.xdr, "base64");
    if (returned.type !== "scvAddress" || Address.fromScAddress(returned.value).toString() !== record.address || !Array.isArray(result.auth) || result.auth.length !== 1) throw Error("Deployment address or authorization mismatch");
    const auth = xdr.SorobanAuthorizationEntry.fromXDR(result.auth[0], "base64");
    if (auth.credentials.type !== "sorobanCredentialsSourceAccount" || auth.rootInvocation.subInvocations.length ||
        auth.rootInvocation.function.type !== "sorobanAuthorizedFunctionTypeCreateContractV2HostFn" ||
        auth.rootInvocation.function.value.toXDR("base64") !== op.func.value.toXDR("base64")) throw Error("Deployment requested additional or changed authorization");
    const final = TransactionBuilder.cloneFrom(raw, { fee: raw.fee, sorobanData: resource, networkPassphrase: STELLAR_TESTNET_PASSPHRASE })
      .clearOperations().addOperation(Operation.invokeHostFunction({ func: op.func, auth: [auth] })).build();
    const decoded = TransactionBuilder.fromXDR(final.toXDR(), STELLAR_TESTNET_PASSPHRASE);
    if (!(decoded instanceof Transaction) || decoded.source !== record.payer || decoded.operations.length !== 1 || decoded.sequence !== raw.sequence ||
        decoded.timeBounds?.maxTime !== raw.timeBounds?.maxTime || decoded.timeBounds?.minTime !== raw.timeBounds?.minTime || BigInt(decoded.fee) !== BigInt(raw.fee) + BigInt(sim.minResourceFee)) throw Error("Deployment envelope mismatch");
    return markDeploymentReviewed({ unsignedXdr: decoded.toXDR(), address: record.address, payer: record.payer, baseFee: raw.fee, resourceFee: sim.minResourceFee, hash: hex(decoded.hash()), minTime: decoded.timeBounds!.minTime, maxTime: decoded.timeBounds!.maxTime });
  }, { signal });
}

/** Independent exact-hash, constructor and current WASM verification. A copied
 * hash/status or simulation alone does not establish wallet creation. */
export async function verifySmartWalletCreation(record: SmartWalletRecord, transactionHash: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal) {
  record = parseSmartWallet(record, record.rpId);
  if (!/^[0-9a-f]{64}$/.test(transactionHash)) throw Error("Enter a valid public deployment hash");
  return withDeadline(async active => {
    const result = await rpc("getTransaction", { hash: transactionHash }, active, fetchImpl);
    if (result.status !== "SUCCESS" || typeof result.envelopeXdr !== "string" || !Number.isSafeInteger(result.ledger) || Number(result.ledger) < 1 ||
        (result.txHash !== undefined && result.txHash !== transactionHash) || typeof result.resultXdr !== "string") throw Error("Creation is not independently confirmed; do not fund this address.");
    const outcome = xdr.TransactionResult.fromXDR(result.resultXdr, "base64").result;
    if (outcome.type !== "txSuccess" || outcome.results.length !== 1 || outcome.results[0].type !== "opInner" ||
        outcome.results[0].tr.type !== "invokeHostFunction" || outcome.results[0].tr.invokeHostFunctionResult.type !== "invokeHostFunctionSuccess") throw Error("Successful deployment operation evidence unavailable");
    const tx = TransactionBuilder.fromXDR(result.envelopeXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(tx instanceof Transaction) || hex(tx.hash()) !== transactionHash || tx.source !== record.payer || tx.operations.length !== 1) throw Error("Deployment transaction identity mismatch");
    const expected = await buildSmartWalletDeployment(record, "0", 1);
    const op = tx.operations[0], want = expected.operations[0];
    if (op.type !== "invokeHostFunction" || want.type !== "invokeHostFunction" || op.source !== undefined ||
        op.func.toXDR("base64") !== want.func.toXDR("base64")) throw Error("Deployment constructor identity mismatch");
    const keys = [contractInstanceKey(record.address), contractInstanceKey(WEBAUTHN_VERIFIER)];
    const found = await rpc("getLedgerEntries", { keys }, active, fetchImpl);
    if (!Number.isSafeInteger(found.latestLedger) || Number(found.latestLedger) < Number(result.ledger)) throw Error("Contract snapshot predates creation evidence");
    requireInstance(found.entries, record.address, SMART_WALLET_WASM);
    requireInstance(found.entries, WEBAUTHN_VERIFIER, WEBAUTHN_VERIFIER_WASM);
    return { hash: transactionHash, ledger: Number(result.ledger) };
  }, { signal });
}

/** Retain reviewed preview identity in memory. A deserialized object cannot be signed. */
const reviewedDeployments = new WeakMap<DeploymentPreview, string>();
function markDeploymentReviewed(preview: DeploymentPreview): DeploymentPreview {
  reviewedDeployments.set(preview, JSON.stringify(preview)); return preview;
}
function reviewedDeployment(preview: DeploymentPreview) {
  return reviewedDeployments.get(preview) === JSON.stringify(preview);
}

function requireDeploymentEnvelope(preview: DeploymentPreview, envelope: string, signed: boolean) {
  if (!reviewedDeployment(preview)) throw Error("Prepare and review a new deployment first");
  const tx = TransactionBuilder.fromXDR(envelope, STELLAR_TESTNET_PASSPHRASE);
  if (!(tx instanceof Transaction) || hex(tx.hash()) !== preview.hash || tx.source !== preview.payer ||
      !tx.timeBounds || Number(tx.timeBounds.maxTime) <= Date.now()/1000 ||
      (signed ? tx.signatures.length !== 1 || !Keypair.fromPublicKey(preview.payer).verify(tx.hash(), tx.signatures[0].signature.toBytes()) : tx.signatures.length !== 0)) throw Error("Invalid, changed or expired deployment envelope");
  return tx;
}
async function currentSequence(payer: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const resp = await fetchImpl(STELLAR_TESTNET_HORIZON_URL + "/accounts/" + payer, { cache: "no-store", signal, redirect: "error" });
  if (!resp.ok) throw Error("Fee payer unavailable");
  const row = await limitedJson(resp, signal) as { account_id?: string; sequence?: string };
  if (paymentSignerError(row, payer) || row.account_id !== payer || typeof row.sequence !== "string" || !/^\d{1,19}$/.test(row.sequence)) throw Error("Invalid fee-payer sequence");
  return BigInt(row.sequence);
}
async function signDeployment(preview: DeploymentPreview, provider: WalletProvider, confirm: () => Promise<boolean>, approved: boolean, signal?: AbortSignal, fetchImpl: typeof fetch = fetch) {
  if (!approved || !provider.signTransaction || !await confirm()) throw Error("Explicit review and an active Testnet signing wallet are required");
  const tx = requireDeploymentEnvelope(preview, preview.unsignedXdr, false);
  const seq = await withDeadline(async active => { await checkVerifier(active, fetchImpl); return currentSequence(preview.payer, fetchImpl, active); }, { signal });
  if (seq + BigInt(1) !== BigInt(tx.sequence) || !await confirm() || signal?.aborted) throw Error("Fee payer changed or sequence is stale");
  const reply = await provider.signTransaction(preview.unsignedXdr, { address: preview.payer, networkPassphrase: STELLAR_TESTNET_PASSPHRASE });
  if (reply.error || reply.signerAddress !== preview.payer || signal?.aborted || !await confirm()) throw Error("Deployment signature declined or changed");
  requireDeploymentEnvelope(preview, reply.signedTxXdr, true);
  return reply.signedTxXdr;
}

/** One controlled submission. No signed XDR is persisted or logged. The durable
 * original hash blocks any other attempt even if the browser/network fails. */
async function submitDeployment(preview: DeploymentPreview, signed: string, confirm: () => Promise<boolean>, storage: Storage, signal?: AbortSignal, fetchImpl: typeof fetch = fetch) {
  if (!navigator.locks?.request) throw Error("Cross-tab coordination unavailable");
  return navigator.locks.request("feyo:testnet:submit:" + preview.payer, { mode: "exclusive", signal }, async () => {
    const key = smartWalletAttemptStorageKey(preview.payer);
    const registration = storage.getItem(SMART_WALLET_KEY);
    const registered = parseSmartWallet(JSON.parse(registration ?? "null"), location.hostname);
    if (registered.address !== preview.address || registered.payer !== preview.payer) throw Error("Saved passkey metadata changed");
    if (storage.getItem(key) !== null || hasOtherTestnetAttempt(storage, preview.payer, key)) throw Error("Resolve the existing transaction attempt first");
    const tx = requireDeploymentEnvelope(preview, signed, true);
    const expected = await buildSmartWalletDeployment(registered, "0", 1);
    const actualOp = tx.operations[0], expectedOp = expected.operations[0];
    if (actualOp.type !== "invokeHostFunction" || expectedOp.type !== "invokeHostFunction" ||
        actualOp.func.toXDR("base64") !== expectedOp.func.toXDR("base64")) throw Error("Saved passkey constructor changed");
    if (!await confirm() || signal?.aborted) throw Error("Wallet changed");
    const seq = await withDeadline(async active => { await checkVerifier(active, fetchImpl); return currentSequence(preview.payer, fetchImpl, active); }, { signal });
    if (seq + BigInt(1) !== BigInt(tx.sequence) || !await confirm() || signal?.aborted) throw Error("Fee payer sequence changed");
    requireDeploymentEnvelope(preview, signed, true);
    if (signal?.aborted || storage.getItem(SMART_WALLET_KEY) !== registration || storage.getItem(key) !== null || hasOtherTestnetAttempt(storage, preview.payer, key)) throw Error("Saved wallet or attempt changed");
    const saved = JSON.stringify({ version: 1, hash: preview.hash, address: preview.address, payer: preview.payer });
    storage.setItem(key, saved);
    storage.setItem(SMART_WALLET_KEY + ".hash", preview.hash);
    if (storage.getItem(key) !== saved || storage.getItem(SMART_WALLET_KEY + ".hash") !== preview.hash) throw Error("Could not persist original hash; no broadcast");
    // Never interpret the acknowledgement as success. The original hash remains
    // saved until an independent exact constructor/instance check succeeds.
    try { await withDeadline(active => rpc("sendTransaction", { transaction: signed }, active, fetchImpl), { signal }); } catch { /* ambiguous, retain hash */ }
    return preview.hash;
  });
}
async function clearDeployment(record: SmartWalletRecord, hash: string, storage: Storage, signal?: AbortSignal, fetchImpl: typeof fetch = fetch) {
  if (!navigator.locks?.request) return;
  await navigator.locks.request("feyo:testnet:submit:" + record.payer, { mode: "exclusive", signal }, async () => {
    const key = smartWalletAttemptStorageKey(record.payer);
    const raw = storage.getItem(key);
    if (!raw) return;
    const current = readSmartWalletDeploymentAttempt(storage, record.payer);
    if (current.status !== "stored") throw Error("Invalid saved deployment attempt");
    const attempt = current.attempt;
    if (attempt.hash !== hash || attempt.address !== record.address || attempt.payer !== record.payer) return;
    await verifySmartWalletCreation(record, hash, fetchImpl, signal);
    if (!signal?.aborted && storage.getItem(key) === raw) storage.removeItem(key);
  });
}

/** Bound wallet confirmation, signing and queued account locks; retain original identity on ambiguity. */
function snapshotDeployment(preview: DeploymentPreview) {
  if (!reviewedDeployment(preview)) throw Error("Prepare and review a new deployment first");
  return markDeploymentReviewed(JSON.parse(JSON.stringify(preview)) as DeploymentPreview);
}
export function signSmartWalletDeployment(preview: DeploymentPreview, provider: WalletProvider, confirm: () => Promise<boolean>, approved: boolean, signal?: AbortSignal, fetchImpl: typeof fetch = fetch) {
  return withDeadline(active => signDeployment(snapshotDeployment(preview), provider, confirm, approved, active, fetchImpl), { signal, timeoutMs: 30_000 });
}
export function submitSmartWalletDeployment(preview: DeploymentPreview, signed: string, confirm: () => Promise<boolean>, storage: Storage, signal?: AbortSignal, fetchImpl: typeof fetch = fetch) {
  return withDeadline(active => submitDeployment(snapshotDeployment(preview), signed, confirm, storage, active, fetchImpl), { signal, timeoutMs: 30_000 });
}
export function clearVerifiedDeploymentAttempt(record: SmartWalletRecord, hash: string, storage: Storage, signal?: AbortSignal, fetchImpl: typeof fetch = fetch) {
  const snapshot = parseSmartWallet(record, record.rpId);
  return withDeadline(active => clearDeployment(snapshot, hash, storage, active, fetchImpl), { signal, timeoutMs: 30_000 });
}
