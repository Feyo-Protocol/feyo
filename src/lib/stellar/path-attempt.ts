import { isSavedAttemptFromBeforeReset } from "./testnet-reset";
import { withDeadline, limitedJson } from "../async/bounded";
import { readPathReadiness } from "./path-readiness";
import { isValidStellarPublicKey } from "./address";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { parsePaymentAmount } from "../payments/money";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "./network";
import { sameAsset } from "./path-quote";
import { decodeUnsignedPathXdr, pathPreviewMatches, type PathPreview } from "./path-preview";
import type { PaymentAsset } from "../payments/intent";

import { hasOtherTestnetAttempt, pathAttemptStorageKey } from "./attempt-keys";
export { pathAttemptStorageKey } from "./attempt-keys";
const HEX = /^[a-f0-9]{64}$/;
const bytesToHex = (tx: Transaction) =>
  Array.from(tx.hash(), (value) => value.toString(16).padStart(2, "0")).join("");
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export interface StoredPathAttempt {
  version: 3;
  attemptId: string;
  preview: PathPreview;
  signedXdr: string;
  transactionHash: string;
  createdAt: string;
  broadcastRequested: boolean;
}
export type PathAttemptLookup =
  | { status: "empty" }
  | { status: "invalid"; reason: string }
  | { status: "stored"; attempt: StoredPathAttempt };
export interface VerifiedPathEvidence {
  readonly network: "testnet";
  readonly transactionHash: string;
  readonly ledger: number;
  readonly ledgerClosedAt: string;
  readonly operationId: string;
  readonly source: string;
  readonly destination: string;
  readonly sourceAsset: PaymentAsset;
  readonly destinationAsset: PaymentAsset;
  readonly sendMax: string;
  readonly sendAmount: string;
  readonly receivedAmount: string;
  readonly verifiedAt: string;
}
const pathEvidence = new WeakSet<object>();
export function isVerifiedPathEvidence(value: unknown): value is VerifiedPathEvidence {
  return !!value && typeof value === "object" && pathEvidence.has(value);
}
export type PathOutcome =
  | { status: "verified"; transactionHash: string; ledger: number;
      sendAmount: string; receivedAmount: string; evidence: VerifiedPathEvidence }
  | { status: "failed" | "mismatched" | "expired" | "pending" | "blocked";
      transactionHash?: string; reason: string; lookup?: "not_found" | "unavailable" };
type Store = Pick<Storage, "getItem" | "setItem">;

function validates(attempt: unknown): attempt is StoredPathAttempt {
  if (!record(attempt) || attempt.version !== 3 ||
    typeof attempt.signedXdr !== "string" || attempt.signedXdr.length > 25000 ||
    typeof attempt.transactionHash !== "string" || !HEX.test(attempt.transactionHash) ||
    typeof attempt.attemptId !== "string" || typeof attempt.createdAt !== "string" ||
    Number.isNaN(Date.parse(attempt.createdAt)) ||
    typeof attempt.broadcastRequested !== "boolean" || !record(attempt.preview)) return false;
  try {
    const preview = attempt.preview as unknown as PathPreview;
    if (!pathPreviewMatches(preview)) return false;
    const unsigned = decodeUnsignedPathXdr(preview.unsignedXdr)?.transaction;
    const signed = TransactionBuilder.fromXDR(attempt.signedXdr, STELLAR_TESTNET_PASSPHRASE);
    return !!unsigned && signed instanceof Transaction &&
      signed.networkPassphrase === STELLAR_TESTNET_PASSPHRASE &&
      signed.signatures.length === 1 &&
      bytesToHex(signed) === bytesToHex(unsigned) &&
      bytesToHex(signed) === attempt.transactionHash &&
      Keypair.fromPublicKey(preview.source).verify(signed.hash(), signed.signatures[0].signature);
  } catch { return false; }
}
export function readPathAttempt(storage: Pick<Storage,"getItem">, source: string): PathAttemptLookup {
  try {
    const raw = storage.getItem(pathAttemptStorageKey(source));
    if (raw === null) return { status:"empty" };
    if (raw.length > 45000) throw Error();
    const attempt: unknown = JSON.parse(raw);
    if (!validates(attempt) || attempt.preview.source !== source) throw Error();
    return { status:"stored", attempt };
  } catch {
    return {status:"invalid", reason:"Saved path payment is missing or invalid. Do not overwrite it."};
  }
}
function write(storage: Store, attempt: StoredPathAttempt): boolean {
  try {
    const raw = JSON.stringify(attempt);
    storage.setItem(pathAttemptStorageKey(attempt.preview.source), raw);
    return storage.getItem(pathAttemptStorageKey(attempt.preview.source)) === raw;
  } catch { return false; }
}
function hasOtherAttempt(storage: Pick<Storage,"getItem">, source: string) {
  try { return hasOtherTestnetAttempt(storage, source, pathAttemptStorageKey(source)); }
  catch { return true; }
}
async function withSourceLock<T>(source: string, work:()=>Promise<T>, blocked:T,
  withLock?: (name:string,fn:()=>Promise<T>)=>Promise<T>):Promise<T> {
  const name = "feyo:testnet:submit:" + source;
  if (withLock) return withLock(name,work);
  if (typeof navigator === "undefined" || !navigator.locks?.request)
    return Promise.resolve(blocked);
  try { return await navigator.locks.request(name,{mode:"exclusive"},work); } catch { return blocked; }
}
export interface PathPersistOptions {
  storage: Store;
  now?:()=>Date;
  signal?:AbortSignal;
  timeoutMs?:number;
  withLock?: (name:string,fn:()=>Promise<PathPersistResult>)=>Promise<PathPersistResult>;
}
export type PathPersistResult =
  {ok:true;attempt:StoredPathAttempt}|{ok:false;reason:string};

/** Saves the signed path before any network broadcast, using the same account lock as classic payments. */
export function persistSignedPath(
  preview:PathPreview, signedXdr:string, options:PathPersistOptions,
):Promise<PathPersistResult> {
  const blocked:PathPersistResult={ok:false,reason:"Browser locking is unavailable."};
  return withSourceLock(preview.source,async()=>{
    if (options.signal?.aborted || hasOtherAttempt(options.storage,preview.source) ||
      readPathAttempt(options.storage,preview.source).status !== "empty")
      return {ok:false,reason:"Another payment attempt is unresolved for this source."};
    const time=(options.now??(()=>new Date()))().getTime();
    if (!pathPreviewMatches(preview) || time >= Number(preview.maxTime)*1000 ||
      time >= preview.quote.expiresAt) return {ok:false,reason:"Quote or signed preview expired."};
    try {
      const tx=TransactionBuilder.fromXDR(signedXdr,STELLAR_TESTNET_PASSPHRASE);
      if (!(tx instanceof Transaction)) throw Error();
      const attempt:StoredPathAttempt={
        version:3,attemptId:crypto.randomUUID(),preview,signedXdr,
        transactionHash:bytesToHex(tx),createdAt:new Date(time).toISOString(),
        broadcastRequested:false,
      };
      if (!validates(attempt)) throw Error();
      return write(options.storage,attempt)?{ok:true,attempt}:
        {ok:false,reason:"Cannot durably store the signed envelope. Nothing was submitted."};
    } catch {return {ok:false,reason:"Signed envelope did not match the reviewed path."};}
  },blocked,options.withLock);
}
function horizonAsset(prefix:string,data:Record<string,unknown>):PaymentAsset|null {
  const type=data[prefix+"asset_type"];
  const code=data[prefix+"asset_code"],issuer=data[prefix+"asset_issuer"];
  if (type==="native")return code===undefined&&issuer===undefined?
    {type:"native",code:"XLM"}:null;
  if ((type==="credit_alphanum4"||type==="credit_alphanum12")&&
    typeof code==="string"&&/^[A-Za-z0-9]{1,12}$/.test(code)&&
    (type!=="credit_alphanum4" || code.length<=4)&&
    (type!=="credit_alphanum12" || code.length>=5)&&isValidStellarPublicKey(issuer))
    return {type:"issued",code,issuer};
  return null;
}
async function findExactPath(
  attempt:StoredPathAttempt, fetchImpl:typeof fetch, signal?:AbortSignal,
):Promise<PathOutcome> {
  const hash=attempt.transactionHash;
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  signal?.addEventListener("abort",cancel,{once:true});
  const timeout=setTimeout(cancel,10000);
  async function get(path:string):Promise<Record<string,unknown>|null> {
    const response=await fetchImpl(STELLAR_TESTNET_HORIZON_URL+path,{
      method:"GET",headers:{Accept:"application/json"},redirect:"error",cache:"no-store",
      credentials:"omit",signal:controller.signal,
    });
    if (response.status===404) return null;
    if (!response.ok) throw Error();
    const value=await limitedJson(response,controller.signal);
    if (!record(value)) throw Error();
    return value;
  }
  try {
    const tx=await get("/transactions/"+hash);
    if (tx===null) return {status:"pending",transactionHash:hash,
      lookup:"not_found",reason:"Hash not found yet; preserve the saved envelope."};
    if (tx.hash!==hash||tx.source_account!==attempt.preview.source||
      tx.operation_count!==1||typeof tx.created_at!=="string"||!Number.isFinite(Date.parse(tx.created_at))||!Number.isSafeInteger(tx.ledger)||
      Number(tx.ledger)<=0||typeof tx.successful!=="boolean")
      return {status:"mismatched",transactionHash:hash,reason:"Transaction evidence disagrees with saved attempt."};
    if (tx.successful===false)
      return {status:"failed",transactionHash:hash,reason:"The exact transaction failed on Testnet."};
    const result=await get("/transactions/"+hash+"/operations");
    const records=result&&record(result._embedded)?result._embedded.records:null;
    if (!Array.isArray(records)||records.length!==1||!record(records[0]))
      return {status:"mismatched",transactionHash:hash,reason:"Missing path operation evidence."};
    const op=records[0];
    const received=parsePaymentAmount(op.amount);
    const spent=parsePaymentAmount(op.source_amount);
    const sendMax=parsePaymentAmount(attempt.preview.quote.sendMax);
    const ledgerMax=parsePaymentAmount(op.source_max);
    const srcAsset=horizonAsset("source_",op),destAsset=horizonAsset("",op);
    if(op.type!=="path_payment_strict_receive"||
      op.transaction_hash!==hash||op.transaction_successful!==true||
      op.source_account!==attempt.preview.source||op.from!==attempt.preview.source||
      op.to!==attempt.preview.destination||typeof op.id!=="string"||!/^\d{1,32}$/.test(op.id)||
      !Array.isArray(op.path)||op.path.length!==attempt.preview.quote.path.length||
      op.path.some((value,index)=>!record(value)||!horizonAsset("",value)||!sameAsset(horizonAsset("",value)!,attempt.preview.quote.path[index]))||
      !spent.ok||!received.ok||!sendMax.ok||!ledgerMax.ok||ledgerMax.value.value!==attempt.preview.quote.sendMax||
      !srcAsset||!destAsset||!sameAsset(srcAsset,attempt.preview.quote.sourceAsset)||
      !sameAsset(destAsset,attempt.preview.quote.destinationAsset)||
      spent.value.minorUnits>sendMax.value.minorUnits||
      received.value.value!==attempt.preview.quote.destinationAmount)
      return {status:"mismatched",transactionHash:hash,
        reason:"Ledger operation does not match exact assets, amounts or send ceiling."};
    const evidence: VerifiedPathEvidence = Object.freeze({ network: "testnet", transactionHash: hash, ledger: Number(tx.ledger),
      ledgerClosedAt: tx.created_at as string, operationId: op.id as string, source: attempt.preview.source, destination: attempt.preview.destination,
      sourceAsset: Object.freeze({...srcAsset}), destinationAsset: Object.freeze({...destAsset}), sendMax: attempt.preview.quote.sendMax,
      sendAmount: spent.value.value, receivedAmount: received.value.value, verifiedAt: new Date().toISOString() });
    pathEvidence.add(evidence);
    return {status:"verified",transactionHash:hash,ledger:Number(tx.ledger),evidence,
      sendAmount:spent.value.value,receivedAmount:received.value.value};
  } catch {
    return {status:"pending",transactionHash:hash,lookup:"unavailable",
      reason:"Horizon evidence unavailable; settlement remains uncertain."};
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort",cancel);
    controller.abort();
  }
}
/** Exact-hash reconciliation; a 404 can become expired only with later ledger evidence. */
async function reconcile(
  attempt:StoredPathAttempt,options:{fetchImpl?:typeof fetch;signal?:AbortSignal;now?:()=>Date;timeoutMs?:number}={},
):Promise<PathOutcome> {
  if (!validates(attempt))return {status:"blocked",reason:"Stored path envelope was modified."};
  const fetchImpl=options.fetchImpl??fetch;
  const initial=await findExactPath(attempt,fetchImpl,options.signal);
  if(initial.status!=="pending"||initial.lookup!=="not_found"||
    (options.now??(()=>new Date()))().getTime()<=Number(attempt.preview.maxTime)*1000)
    return initial;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),5000);
  try {
    const response=await fetchImpl(STELLAR_TESTNET_HORIZON_URL+"/ledgers?order=desc&limit=1",{
      method:"GET",redirect:"error",credentials:"omit",signal:controller.signal,
    });
    if (!response.ok)return initial;
    const body=await limitedJson(response,controller.signal);
    const rows=record(body)&&record(body._embedded)?body._embedded.records:null;
    const newest=Array.isArray(rows)?rows[0]:null;
    if (!record(newest)||!Number.isSafeInteger(newest.sequence)||Number(newest.sequence)<=0||typeof newest.closed_at!=="string"||
      !Number.isFinite(Date.parse(newest.closed_at))||Date.parse(newest.closed_at)<=Number(attempt.preview.maxTime)*1000)return initial;
    const second=await findExactPath(attempt,fetchImpl,options.signal);
    return second.status==="pending"&&second.lookup==="not_found"?
      {status:"expired",transactionHash:attempt.transactionHash,
        reason:"A later ledger closed after expiry and the exact hash remains absent."}:second;
  } catch{return initial;}finally{clearTimeout(timeout);controller.abort();}
}
const resolutions = new WeakMap<object, { source: string; id: string; hash: string }>();
/** Independent results are local capabilities, never trusted after copying/JSON or for another attempt. */
export async function reconcilePath(attempt: StoredPathAttempt,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal; now?: () => Date; timeoutMs?: number } = {}): Promise<PathOutcome> {
  try {
    if (!validates(attempt)) return {status:"blocked",reason:"Saved envelope is invalid; preserve it."};
    const snapshot: StoredPathAttempt = JSON.parse(JSON.stringify(attempt));
    const outcome = await withDeadline(signal => reconcile(snapshot, {...options,signal}), options);
    if (["verified", "failed", "expired"].includes(outcome.status)) {
      resolutions.set(outcome, { source: snapshot.preview.source, id: snapshot.attemptId, hash: snapshot.transactionHash });
      Object.freeze(outcome);
    }
    return outcome;
  } catch { return {status:"pending",lookup:"unavailable",reason:"Exact-hash read cancelled or timed out; preserve the original signed attempt."}; }
}
export async function clearResolvedPath(storage: Pick<Storage,"getItem"|"removeItem">, source: string, outcome: unknown,
  options: {withLock?: (name:string,fn:()=>Promise<boolean>)=>Promise<boolean>} = {}): Promise<boolean> {
  if (!outcome || typeof outcome !== "object") return false;
  const proof = resolutions.get(outcome);
  if (!proof || proof.source !== source) return false;
  return withSourceLock(source, async () => {
    const current = readPathAttempt(storage,source);
    if (current.status !== "stored" || current.attempt.attemptId !== proof.id || current.attempt.transactionHash !== proof.hash) return false;
    storage.removeItem(pathAttemptStorageKey(source));
    return storage.getItem(pathAttemptStorageKey(source)) === null;
  },false,options.withLock);
}
export interface PathSubmitOptions {
  storage:Store;
  confirmWallet:()=>Promise<boolean>;
  fetchImpl?:typeof fetch;
  signal?:AbortSignal;
  timeoutMs?:number;
  withLock?:(name:string,fn:()=>Promise<PathOutcome>)=>Promise<PathOutcome>;
}
function submitPath(
  attempt:StoredPathAttempt,options:PathSubmitOptions,
):Promise<PathOutcome> {
  const blocked:PathOutcome={status:"blocked",reason:"Readiness, wallet, coordination or storage could not be confirmed. Preserve the signed attempt."};
  return withSourceLock(attempt.preview.source,async()=>{
    if (options.signal?.aborted) return blocked;
    const saved=readPathAttempt(options.storage,attempt.preview.source);
    if (saved.status!=="stored"||saved.attempt.attemptId!==attempt.attemptId||
      saved.attempt.signedXdr!==attempt.signedXdr||
      hasOtherAttempt(options.storage,attempt.preview.source))
      return {status:"blocked",reason:"Stored signed envelope changed or another payment is unresolved."};
    if (!await options.confirmWallet()||options.signal?.aborted)
      return {status:"blocked",reason:"Wallet account/network changed."};
    const prior=await reconcilePath(attempt,options);
    if(prior.status!=="pending"||prior.lookup!=="not_found")return prior;
    if(isSavedAttemptFromBeforeReset(options.storage,saved.attempt.createdAt))
      return {status:"blocked",reason:"This saved attempt is from before the reset and cannot be submitted on the new Testnet."};
    if(Date.now()>=Number(attempt.preview.maxTime)*1000)
      return {status:"pending",transactionHash:attempt.transactionHash,
        reason:"Envelope has expired. Check exact hash instead of resubmitting."};
    const ready=await readPathReadiness(attempt.preview.source,attempt.preview.destination,attempt.preview.quote,options);
    if(BigInt(ready.sequence)+BigInt(1)!==BigInt(attempt.preview.sequence)||BigInt(ready.fee)>BigInt(attempt.preview.feeStroops))
      return {status:"blocked",reason:"Source sequence or required fee changed; preserve the original envelope."};
    if (!await options.confirmWallet()||options.signal?.aborted)
      return {status:"blocked",reason:"Wallet changed before broadcast."};
    const refreshed=readPathAttempt(options.storage,attempt.preview.source);
    if(refreshed.status!=="stored"||refreshed.attempt.attemptId!==attempt.attemptId||
      refreshed.attempt.signedXdr!==attempt.signedXdr||hasOtherAttempt(options.storage,attempt.preview.source)||
      options.signal?.aborted||Date.now()>=Number(attempt.preview.maxTime)*1000)
      return {status:"blocked",reason:"Stored envelope changed before broadcast."};
    const marked={...refreshed.attempt,broadcastRequested:true};
    if(!write(options.storage,marked))
      return {status:"blocked",reason:"Cannot persist broadcast intent; no transfer sent."};
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    options.signal?.addEventListener("abort",cancel,{once:true});
    const timeout=setTimeout(cancel,12000);
    try {
      const response=await (options.fetchImpl??fetch)(STELLAR_TESTNET_HORIZON_URL+"/transactions",{
        method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded",Accept:"application/json"},
        body:new URLSearchParams({tx:marked.signedXdr}),redirect:"error",
        credentials:"omit",signal:controller.signal,
      });
      if(response.ok){
        const body=await limitedJson(response,controller.signal);
        if(!record(body)||body.hash!==attempt.transactionHash)
          return {status:"pending",transactionHash:attempt.transactionHash,
            reason:"Horizon response was not bound to exact hash; check ledger."};
      }
    } catch {/* No automatic retry: network could already have accepted identical signed XDR. */}
    finally{clearTimeout(timeout);options.signal?.removeEventListener("abort",cancel);controller.abort();}
    return reconcilePath(marked,options);
  },blocked,options.withLock);
}

export async function submitPersistedPath(attempt: StoredPathAttempt, options: PathSubmitOptions): Promise<PathOutcome> {
  const blocked: PathOutcome = {status:"blocked",reason:"Readiness, wallet, coordination or storage could not be confirmed. Preserve the signed attempt."};
  try {
    if (!validates(attempt)) return blocked;
    return await withDeadline(signal => submitPath(JSON.parse(JSON.stringify(attempt)), {...options,signal}), {...options,timeoutMs: options.timeoutMs ?? 30_000});
  } catch { return blocked; }
}
