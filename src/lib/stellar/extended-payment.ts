import { isSavedAttemptFromBeforeReset } from "./testnet-reset";
import { Address, Keypair, StrKey, Transaction, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { withDeadline, limitedJson } from "../async/bounded";
import type { PaymentAsset, PaymentIntent } from "../payments/intent";
import { buildUnsignedTestnetPaymentPreview, samePaymentAsset } from "./payment-preview";
import { combineCosignatures, inspectCosignPackage, readCosignPolicy } from "./cosigning";
import { buildContractTransfer, decodeContractTransfer, simulateContractTransfer } from "./contract-transfer";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "./network";
import { ACCOUNT_RPC_URL } from "./rpc-accounts";
import { isContractDestination, isValidStellarPublicKey, parseStellarDestination } from "./address";
import { paymentSignerError } from "./signers";
import { destinationAllowsNoMemo, latestTestnetLedgerAfter } from "./payment-attempt";
import { recheckIssuedAssetPaymentAccounts } from "./issued-asset-readiness";
import { createTestnetHorizonVerificationClient, verifyTestnetPaymentWithTimeout } from "./payment-verification";
import { extendedAttemptStorageKey, hasOtherTestnetAttempt } from "./attempt-keys";

export type ExtendedPackage = { kind: "shared" | "contract"; unsignedXdr: string; asset: PaymentAsset };
type Summary = ReturnType<typeof inspectCosignPackage> | ReturnType<typeof decodeContractTransfer>;
type Policy = ReturnType<typeof readCosignPolicy>;
type ReadOptions = { fetchImpl?: typeof fetch; signal?: AbortSignal; now?: () => number; timeoutMs?: number };
const clock = (options: ReadOptions) => BigInt(Math.floor((options.now ?? Date.now)() / 1000));
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const decodeTx = (value: string) => {
  if (typeof value !== "string" || value.length > 30_000) throw Error("Invalid envelope");
  const tx = TransactionBuilder.fromXDR(value, STELLAR_TESTNET_PASSPHRASE);
  if (!(tx instanceof Transaction) || tx.toXDR() !== value) throw Error("Invalid transaction");
  return tx;
};
function validAsset(asset: PaymentAsset) {
  return record(asset) && ((asset.type === "native" && asset.code === "XLM" && !("issuer" in asset)) ||
    (asset.type === "issued" && typeof asset.code === "string" && /^[A-Za-z0-9]{1,12}$/.test(asset.code) && isValidStellarPublicKey(asset.issuer)));
}
export function summarizePackage(pkg: ExtendedPackage, now: bigint): Summary {
  if (!validAsset(pkg.asset)) throw Error("Invalid asset");
  if (pkg.kind === "shared") {
    const summary = inspectCosignPackage(pkg.unsignedXdr, now);
    if (!samePaymentAsset(summary.asset, pkg.asset)) throw Error("Asset mismatch");
    // Refuse extra preconditions (including extra signer requirements) or non-classic extension data.
    const env = decodeTx(pkg.unsignedXdr).toEnvelope();
    if (env.type !== "envelopeTypeTx" || env.value.tx.ext.type !== "v0" || env.value.tx.cond.type !== "precondTime") throw Error("Unsupported transaction preconditions");
    return summary;
  }
  if (pkg.kind !== "contract") throw Error("Unrecognized payment kind");
  const summary = decodeContractTransfer(pkg.unsignedXdr, pkg.asset);
  if (BigInt(summary.minTime) > now || BigInt(summary.maxTime) <= now) throw Error("Preview expired or not yet valid");
  return summary;
}
export function exportSigningPackage(pkg: ExtendedPackage, now: bigint): string {
  if (pkg.kind !== "shared") throw Error("Only shared payments are exported");
  return JSON.stringify({ version: 1, network: "testnet", unsignedXdr: pkg.unsignedXdr, summary: summarizePackage(pkg, now) });
}
export function importSigningPackage(text: string, now: bigint): ExtendedPackage {
  if (text.length > 40_000) throw Error("Package too large");
  const value = JSON.parse(text);
  if (value?.version !== 1 || value.network !== "testnet" || typeof value.unsignedXdr !== "string") throw Error("Invalid Testnet package");
  const summary = inspectCosignPackage(value.unsignedXdr, now);
  const pkg: ExtendedPackage = { kind: "shared", unsignedXdr: value.unsignedXdr, asset: summary.asset };
  summarizePackage(pkg, now); // Never trust the copied summary.
  return pkg;
}
export async function fetchAccount(address: string, options: ReadOptions = {}) {
  if (!isValidStellarPublicKey(address)) throw Error("Invalid account");
  return withDeadline(async signal => {
    const response = await (options.fetchImpl ?? fetch)(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${address}`, { signal, cache: "no-store" });
    if (!response.ok) throw Error("Account unavailable");
    const body = await limitedJson(response, signal);
    if (!record(body) || body.account_id !== address) throw Error("Account mismatch");
    return body;
  }, options);
}
export async function buildExtendedPackage(kind: ExtendedPackage["kind"], source: string, intent: PaymentIntent, validitySeconds: number, options: ReadOptions = {}): Promise<ExtendedPackage> {
  if (intent.network !== "testnet" || intent.status !== "draft" || !validAsset(intent.asset)) throw Error("Invalid Testnet draft");
  if (kind === "shared") {
    const account = await fetchAccount(source, options);
    readCosignPolicy(account, source);
    const result = await buildUnsignedTestnetPaymentPreview(source, intent, { ...options, now: () => new Date((options.now ?? Date.now)()), sharedAccount: true, validitySeconds });
    if (!result.ok) throw Error(result.error.message);
    const pkg: ExtendedPackage = { kind, unsignedXdr: result.preview.unsignedXdr, asset: intent.asset };
    summarizePackage(pkg, clock(options));
    return pkg;
  }
  if (!isContractDestination(intent.destination)) throw Error("Contract destination required");
  const account = await fetchAccount(source, options);
  const policy = readCosignPolicy(account, source);
  if (paymentSignerError(account, source)) throw Error("Contract transfer requires sufficient source-account signature weight");
  const input = { source, destination: intent.destination, asset: intent.asset, amount: intent.amount.value };
  const raw = buildContractTransfer(input, policy.sequence, "100", Number(clock(options)));
  const simulated = await withDeadline(signal => simulateContractTransfer(raw, input, options.fetchImpl ?? fetch, signal), options);
  const pkg: ExtendedPackage = { kind, unsignedXdr: simulated.unsignedXdr, asset: intent.asset };
  summarizePackage(pkg, clock(options));
  return pkg;
}
export async function freshPolicy(pkg: ExtendedPackage, options: ReadOptions = {}) {
  const summary = summarizePackage(pkg, clock(options));
  const account = await fetchAccount(summary.source, options);
  const policy = readCosignPolicy(account, summary.source);
  if (BigInt(policy.sequence) + BigInt(1) !== BigInt(summary.sequence)) throw Error("Source sequence changed");
  if (pkg.kind === "contract" && paymentSignerError(account, summary.source)) throw Error("Source signer policy changed");
  return { summary, account, policy };
}
export function checkWalletSignature(pkg: ExtendedPackage, signed: string, signer: string, account: unknown, now: bigint) {
  const summary = summarizePackage(pkg, now);
  const original = decodeTx(pkg.unsignedXdr), candidate = decodeTx(signed);
  if (hex(original.hash()) !== hex(candidate.hash()) || candidate.signatures.length !== 1) throw Error("Wallet changed envelope or signature count");
  const policy = readCosignPolicy(account, summary.source);
  if (BigInt(policy.sequence) + BigInt(1) !== BigInt(summary.sequence) || !policy.signers.some(s => s.key === signer && s.weight > 0) ||
      (pkg.kind === "contract" && signer !== summary.source)) throw Error("Wallet is not an eligible signer");
  const key = Keypair.fromPublicKey(signer), signature = candidate.signatures[0];
  if (!key.signatureHint().every((b, i) => b === signature.hint.toBytes()[i]) || !key.verify(candidate.hash(), signature.signature)) throw Error("Wallet signature did not match");
  return signed;
}
function policyAccount(policy: Policy) {
  return { account_id: policy.source, sequence: policy.sequence, thresholds: { med_threshold: policy.threshold },
    signers: policy.signers.map(s => ({ ...s, type: "ed25519_public_key" })) };
}
function combine(pkg: ExtendedPackage, copies: string[], account: unknown, now: bigint) {
  if (pkg.kind === "shared") return combineCosignatures(pkg.unsignedXdr, copies, account, now);
  const summary = summarizePackage(pkg, now);
  if (copies.length !== 1) throw Error("One source signature required");
  const policy = readCosignPolicy(account, summary.source);
  const signedXdr = checkWalletSignature(pkg, copies[0], summary.source, account, now);
  const weight = policy.signers.find(s => s.key === summary.source)?.weight ?? 0;
  return { summary, signedBy: [summary.source], weight, threshold: policy.threshold, ready: weight >= policy.threshold, signedXdr };
}
export async function collectExtendedSignatures(pkg: ExtendedPackage, copies: string[], options: ReadOptions = {}) {
  const { account } = await freshPolicy(pkg, options);
  return combine(pkg, copies, account, clock(options));
}
export type ExtendedAttempt = { version: 5; attemptId: string; pkg: ExtendedPackage; source: string; signedXdr: string; transactionHash: string; policy: Policy; createdAt: string; broadcastRequested: boolean };
function validateAttempt(attempt: ExtendedAttempt): Summary {
  if (attempt.version !== 5 || typeof attempt.attemptId !== "string" || !attempt.attemptId ||
      typeof attempt.broadcastRequested !== "boolean" || !Number.isFinite(Date.parse(attempt.createdAt))) throw Error("Invalid saved record");
  const original = decodeTx(attempt.pkg.unsignedXdr);
  const summary = summarizePackage(attempt.pkg, BigInt(original.timeBounds!.minTime));
  if (![summary.minTime, summary.maxTime].every(value => Number.isSafeInteger(Number(value)) && Number.isFinite(new Date(Number(value) * 1000).getTime()))) throw Error("Invalid saved time bounds");
  const result = combine(attempt.pkg, [attempt.signedXdr], policyAccount(attempt.policy), BigInt(summary.minTime));
  if (!result.ready || result.signedXdr !== attempt.signedXdr || summary.source !== attempt.source ||
      hex(original.hash()) !== attempt.transactionHash) throw Error("Saved envelope mismatch");
  return summary;
}
/** Decode saved fields even after expiry; this is not new settlement evidence. */
export function summarizeExtendedAttempt(attempt: ExtendedAttempt): Summary { return validateAttempt(attempt); }
export function readExtendedAttempt(storage: Pick<Storage, "getItem">, source: string) {
  try {
    const raw = storage.getItem(extendedAttemptStorageKey(source));
    if (raw === null) return { status: "empty" as const };
    if (raw.length > 100_000) throw Error();
    const attempt = JSON.parse(raw) as ExtendedAttempt;
    validateAttempt(attempt);
    if (attempt.source !== source) throw Error();
    return { status: "stored" as const, attempt };
  } catch { return { status: "invalid" as const }; }
}
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type LockOptions = { storage: Store; signal?: AbortSignal; timeoutMs?: number; lock?: <T>(name: string, work: () => Promise<T>) => Promise<T> };
async function withLock<T>(source: string, options: LockOptions, work: () => Promise<T>) {
  const name = "feyo:testnet:submit:" + source;
  const run = () => withDeadline(() => work(), { signal: options.signal, timeoutMs: options.timeoutMs ?? 30_000 });
  if (options.lock) return options.lock(name, run);
  if (typeof navigator === "undefined" || !navigator.locks?.request) throw Error("Browser account locking unavailable");
  return navigator.locks.request(name, { mode: "exclusive", signal: options.signal }, run);
}
function save(storage: Store, attempt: ExtendedAttempt) {
  const raw = JSON.stringify(attempt);
  const key = extendedAttemptStorageKey(attempt.source);
  storage.setItem(key, raw);
  if (storage.getItem(key) !== raw) throw Error("Could not durably save attempt");
}
async function persistAttempt(pkg: ExtendedPackage, copies: string[], options: ReadOptions & LockOptions) {
  const summary = summarizePackage(pkg, clock(options));
  return withLock(summary.source, options, async () => {
    const { account, policy } = await freshPolicy(pkg, options);
    const result = combine(pkg, copies, account, clock(options));
    if (!result.ready) throw Error("Signature threshold not reached");
    const key = extendedAttemptStorageKey(summary.source);
    if (options.signal?.aborted || hasOtherTestnetAttempt(options.storage, summary.source, key) || options.storage.getItem(key) !== null) throw Error("Resolve the existing saved attempt first");
    const attempt: ExtendedAttempt = { version: 5, attemptId: crypto.randomUUID(), pkg, source: summary.source, signedXdr: result.signedXdr,
      transactionHash: hex(decodeTx(pkg.unsignedXdr).hash()), policy, createdAt: new Date((options.now ?? Date.now)()).toISOString(), broadcastRequested: false };
    validateAttempt(attempt);
    save(options.storage, attempt);
    return attempt;
  });
}
export type ExtendedOutcome = { status: "verified" | "failed" | "mismatched" | "pending" | "expired"; transactionHash: string; message: string; ledger?: number; lookup?: "not_found" | "unavailable" };
async function rpc(method: string, params: unknown, options: ReadOptions) {
  return withDeadline(async signal => {
    const response = await (options.fetchImpl ?? fetch)(ACCOUNT_RPC_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal, cache: "no-store" });
    if (!response.ok) throw Error("RPC unavailable");
    const body = await limitedJson(response, signal, 2_000_000);
    if (!record(body) || body.jsonrpc !== "2.0" || body.id !== 1 || body.error || !record(body.result)) throw Error("Malformed RPC response");
    return body.result;
  }, options);
}
/** Independent RPC transaction/result/operation-event verification. Diagnostic events never count. */
export function checkContractResult(attempt: ExtendedAttempt, data: Record<string, unknown>): ExtendedOutcome {
  const summary = validateAttempt(attempt);
  if (attempt.pkg.kind !== "contract" || !("contractId" in summary)) throw Error("Wrong attempt kind");
  const transactionHash = attempt.transactionHash;
  if (data.status === "NOT_FOUND") {
    if (data.txHash !== undefined && data.txHash !== transactionHash) throw Error("Wrong lookup hash");
    // A missing hash is conclusive only if the provider retained the entire validity window.
    const { oldestLedgerCloseTime: oldest, latestLedgerCloseTime: latest, oldestLedger, latestLedger } = data;
    if (data.txHash === transactionHash && typeof oldest === "number" && Number.isSafeInteger(oldest) && oldest > 0 &&
        typeof latest === "number" && Number.isSafeInteger(latest) && oldest <= latest &&
        Number.isSafeInteger(oldestLedger) && Number(oldestLedger) > 0 && Number.isSafeInteger(latestLedger) && Number(latestLedger) >= Number(oldestLedger) &&
        BigInt(oldest) <= BigInt(summary.minTime) && BigInt(latest) > BigInt(summary.maxTime)) {
      return { status: "expired", transactionHash, ledger: Number(latestLedger), message: "Original hash absent across retained validity window" };
    }
    return { status: "pending", transactionHash, message: "Original hash not found yet", lookup: "not_found" };
  }
  if (data.txHash !== transactionHash || !Number.isSafeInteger(data.ledger) || Number(data.ledger) <= 0 || typeof data.envelopeXdr !== "string" || typeof data.resultXdr !== "string") throw Error("Invalid transaction evidence");
  if (hex(decodeTx(data.envelopeXdr).hash()) !== transactionHash) throw Error("Wrong transaction envelope");
  const result = xdr.TransactionResult.fromXDR(data.resultXdr, "base64").result;
  if (data.status === "FAILED" && result.type !== "txSuccess") return { status: "failed", transactionHash, message: "Ledger reports a failed transaction", ledger: Number(data.ledger) };
  if (data.status !== "SUCCESS" || result.type !== "txSuccess" || result.results.length !== 1 ||
      result.results[0].type !== "opInner" || result.results[0].tr.type !== "invokeHostFunction" ||
      result.results[0].tr.invokeHostFunctionResult.type !== "invokeHostFunctionSuccess" || typeof data.resultMetaXdr !== "string") throw Error("Invalid transfer result");
  const meta = xdr.TransactionMeta.fromXDR(data.resultMetaXdr, "base64");
  const events = meta.type === "v3" && meta.value.operations.length === 1 ? meta.value.sorobanMeta?.events :
    meta.type === "v4" && meta.value.operations.length === 1 ? meta.value.operations[0].events : undefined;
  if (!events) throw Error("Missing operation events");
  const expectedTopics = [nativeToScVal("transfer", { type: "symbol" }), new Address(summary.source).toScVal(), new Address(summary.destination).toScVal()];
  const amount = nativeToScVal(BigInt(summary.amountStroops), { type: "i128" }).toXDR("base64");
  const transfers = events.filter(event => event.type.name === "contract" && event.contractId &&
    StrKey.encodeContract(event.contractId.toBytes()) === summary.contractId && event.body.value.topics[0]?.toXDR("base64") === expectedTopics[0].toXDR("base64"));
  const exact = transfers.length === 1 && transfers[0].body.value.topics.length >= 3 &&
    transfers[0].body.value.topics.length <= 4 && expectedTopics.every((topic, i) => transfers[0].body.value.topics[i].toXDR("base64") === topic.toXDR("base64")) &&
    (transfers[0].body.value.topics.length === 3 || transfers[0].body.value.topics[3].toXDR("base64") === nativeToScVal(summary.asset.type === "native" ? "native" : summary.asset.code + ":" + summary.asset.issuer, { type: "string" }).toXDR("base64")) &&
    transfers[0].body.value.data.toXDR("base64") === amount;
  return exact ? { status: "verified", transactionHash, ledger: Number(data.ledger), message: "Verified exact SAC transfer event" } :
    { status: "mismatched", transactionHash, message: "Ledger event did not prove the reviewed transfer" };
}
export async function reconcileExtended(attempt: ExtendedAttempt, options: ReadOptions = {}): Promise<ExtendedOutcome> {
  const summary = validateAttempt(attempt);
  const transactionHash = attempt.transactionHash;
  if (attempt.pkg.kind === "shared") {
    const client = createTestnetHorizonVerificationClient({ fetchImpl: options.fetchImpl });
    const verification = await verifyTestnetPaymentWithTimeout({ network: "testnet", transactionHash, source: summary.source,
      destination: summary.destination, asset: summary.asset, amountStroops: BigInt(summary.amountStroops) }, { client, signal: options.signal });
    if (verification.status === "verified") return { status: "verified", transactionHash, ledger: verification.evidence.ledger, message: "Verified exact classic payment" };
    if (verification.status === "failed" || verification.status === "mismatched") return { status: verification.status, transactionHash, message: "Ledger result did not settle the reviewed payment" };
    if (verification.status === "not_found") return { status: "pending", transactionHash, lookup: "not_found", message: "Original hash not found yet" };
  } else {
    try { return checkContractResult(attempt, await rpc("getTransaction", { hash: transactionHash }, options)); } catch { /* uncertain */ }
  }
  return { status: "pending", transactionHash, lookup: "unavailable", message: "Original hash result uncertain; retain saved attempt" };
}
async function submitAttempt(attempt: ExtendedAttempt, options: ReadOptions & LockOptions & { confirmWallet: () => Promise<boolean>; signer: string }) {
  return withLock(attempt.source, options, async () => {
    const key = extendedAttemptStorageKey(attempt.source);
    const initial = readExtendedAttempt(options.storage, attempt.source);
    if (initial.status !== "stored" || initial.attempt.attemptId !== attempt.attemptId || initial.attempt.signedXdr !== attempt.signedXdr ||
        initial.attempt.transactionHash !== attempt.transactionHash || hasOtherTestnetAttempt(options.storage, attempt.source, key)) throw Error("Saved attempt changed or another attempt exists");
    const previous = await reconcileExtended(initial.attempt, options);
    if (previous.status !== "pending" || previous.lookup !== "not_found") return previous;
    if (isSavedAttemptFromBeforeReset(options.storage, initial.attempt.createdAt)) throw Error("This saved attempt is from before the reset and cannot be submitted on the new Testnet.");
    const { summary, account } = await freshPolicy(initial.attempt.pkg, options);
    const checked = combine(initial.attempt.pkg, [initial.attempt.signedXdr], account, clock(options));
    if (!checked.ready || checked.signedXdr !== initial.attempt.signedXdr) throw Error("Current signature threshold not reached");
    if (initial.attempt.pkg.kind === "shared") {
      if (!await destinationAllowsNoMemo(summary.destination, options.fetchImpl ?? fetch, options.signal)) throw Error("Destination memo requirement unavailable");
      if (summary.asset.type === "issued" && !(await recheckIssuedAssetPaymentAccounts(summary.source, parseStellarDestination(summary.destination)!.baseAddress, summary.asset, summary.amountStroops, summary.feeStroops, options.fetchImpl ?? fetch, options.signal)).ok) throw Error("Issued trustline readiness changed");
    }
    if (!await options.confirmWallet()) throw Error("Wallet changed");
    // Immediately before broadcast, refresh the current policy and sequence again.
    const final = await freshPolicy(initial.attempt.pkg, options);
    if (!final.policy.signers.some(s => s.key === options.signer && s.weight > 0) ||
      (initial.attempt.pkg.kind === "contract" && options.signer !== summary.source) ||
      !combine(initial.attempt.pkg, [initial.attempt.signedXdr], final.account, clock(options)).ready ||
      options.signal?.aborted || options.storage.getItem(key) !== JSON.stringify(initial.attempt) || hasOtherTestnetAttempt(options.storage, attempt.source, key)) throw Error("Source, saved attempt or context changed");
    const marked = { ...initial.attempt, broadcastRequested: true };
    save(options.storage, marked);
    try {
      if (initial.attempt.pkg.kind === "contract") await rpc("sendTransaction", { transaction: marked.signedXdr }, options);
      else await withDeadline(async signal => { await (options.fetchImpl ?? fetch)(`${STELLAR_TESTNET_HORIZON_URL}/transactions`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ tx: marked.signedXdr }), signal }); }, options);
    } catch { /* submission can be ambiguous; always recover original hash */ }
    return reconcileExtended(marked, options);
  });
}
async function clearAttempt(attempt: ExtendedAttempt, options: ReadOptions & LockOptions) {
  return withLock(attempt.source, options, async () => {
    const current = readExtendedAttempt(options.storage, attempt.source);
    if (current.status !== "stored" || current.attempt.attemptId !== attempt.attemptId || current.attempt.signedXdr !== attempt.signedXdr) throw Error("Saved attempt changed");
    let result = await reconcileExtended(current.attempt, options);
    const summary = validateAttempt(current.attempt);
    if (current.attempt.pkg.kind === "shared" && result.status === "pending" && result.lookup === "not_found" && clock(options) > BigInt(summary.maxTime)) {
      const ledger = await latestTestnetLedgerAfter(summary.maxTime, options.fetchImpl ?? fetch, options.signal);
      if (ledger) {
        result = await reconcileExtended(current.attempt, options);
        if (result.status === "pending" && result.lookup === "not_found" && current.attempt.pkg.kind === "shared") result = { status: "expired", transactionHash: attempt.transactionHash, message: "Hash absent after expiry", ledger };
      }
    }
    if (!["verified", "failed", "expired"].includes(result.status) || options.signal?.aborted || options.storage.getItem(extendedAttemptStorageKey(attempt.source)) !== JSON.stringify(current.attempt)) throw Error("Original hash is not independently resolved");
    options.storage.removeItem(extendedAttemptStorageKey(attempt.source));
    return result;
  });
}


/** Bound lock acquisition and work, snapshot inputs, and abort late continuations before mutation. */
export async function persistExtendedAttempt(pkg: ExtendedPackage, copies: string[], options: ReadOptions & LockOptions) {
  const snapshot: ExtendedPackage = JSON.parse(JSON.stringify(pkg));
  return withDeadline(signal => persistAttempt(snapshot, [...copies], { ...options, signal }), { signal: options.signal, timeoutMs: options.timeoutMs ?? 30_000 });
}
export async function submitExtended(attempt: ExtendedAttempt, options: ReadOptions & LockOptions & { confirmWallet: () => Promise<boolean>; signer: string }) {
  const snapshot: ExtendedAttempt = JSON.parse(JSON.stringify(attempt));
  validateAttempt(snapshot);
  return withDeadline(signal => submitAttempt(snapshot, { ...options, signal }), { signal: options.signal, timeoutMs: options.timeoutMs ?? 30_000 });
}
export async function clearExtended(attempt: ExtendedAttempt, options: ReadOptions & LockOptions) {
  const snapshot: ExtendedAttempt = JSON.parse(JSON.stringify(attempt));
  validateAttempt(snapshot);
  return withDeadline(signal => clearAttempt(snapshot, { ...options, signal }), { signal: options.signal, timeoutMs: options.timeoutMs ?? 30_000 });
}
