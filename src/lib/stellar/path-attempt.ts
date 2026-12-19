import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { parsePaymentAmount } from "../payments/money";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "./network";
import { readTestnetSourceSequence } from "./source-sequence";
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
export type PathOutcome =
  | { status: "verified"; transactionHash: string; ledger: number;
      sendAmount: string; receivedAmount: string }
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
    if (hasOtherAttempt(options.storage,preview.source) ||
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
    typeof issuer==="string"&&/^G[A-Z2-7]{55}$/.test(issuer))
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
    const value:unknown=await response.json();
    if (!record(value)) throw Error();
    return value;
  }
  try {
    const tx=await get("/transactions/"+hash);
    if (tx===null) return {status:"pending",transactionHash:hash,
      lookup:"not_found",reason:"Hash not found yet; preserve the saved envelope."};
    if (tx.hash!==hash||tx.source_account!==attempt.preview.source||
      tx.operation_count!==1||!Number.isSafeInteger(tx.ledger)||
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
    const srcAsset=horizonAsset("source_",op),destAsset=horizonAsset("",op);
    if(op.type!=="path_payment_strict_receive"||
      op.transaction_hash!==hash||op.transaction_successful!==true||
      op.source_account!==attempt.preview.source||op.from!==attempt.preview.source||
      op.to!==attempt.preview.destination||!spent.ok||!received.ok||!sendMax.ok||
      !srcAsset||!destAsset||!sameAsset(srcAsset,attempt.preview.quote.sourceAsset)||
      !sameAsset(destAsset,attempt.preview.quote.destinationAsset)||
      spent.value.minorUnits>sendMax.value.minorUnits||
      received.value.value!==attempt.preview.quote.destinationAmount)
      return {status:"mismatched",transactionHash:hash,
        reason:"Ledger operation does not match exact assets, amounts or send ceiling."};
    return {status:"verified",transactionHash:hash,ledger:Number(tx.ledger),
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
export async function reconcilePath(
  attempt:StoredPathAttempt,options:{fetchImpl?:typeof fetch;signal?:AbortSignal;now?:()=>Date}={},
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
    const body:unknown=await response.json();
    const rows=record(body)&&record(body._embedded)?body._embedded.records:null;
    const newest=Array.isArray(rows)?rows[0]:null;
    if (!record(newest)||typeof newest.closed_at!=="string"||
      Date.parse(newest.closed_at)<=Number(attempt.preview.maxTime)*1000)return initial;
    const second=await findExactPath(attempt,fetchImpl,options.signal);
    return second.status==="pending"&&second.lookup==="not_found"?
      {status:"expired",transactionHash:attempt.transactionHash,
        reason:"A later ledger closed after expiry and the exact hash remains absent."}:second;
  } catch{return initial;}finally{clearTimeout(timeout);controller.abort();}
}
export interface PathSubmitOptions {
  storage:Store;
  confirmWallet:()=>Promise<boolean>;
  fetchImpl?:typeof fetch;
  signal?:AbortSignal;
  withLock?:(name:string,fn:()=>Promise<PathOutcome>)=>Promise<PathOutcome>;
}
export function submitPersistedPath(
  attempt:StoredPathAttempt,options:PathSubmitOptions,
):Promise<PathOutcome> {
  const blocked:PathOutcome={status:"blocked",reason:"Browser locking is unavailable; no transfer sent."};
  return withSourceLock(attempt.preview.source,async()=>{
    const saved=readPathAttempt(options.storage,attempt.preview.source);
    if (saved.status!=="stored"||saved.attempt.attemptId!==attempt.attemptId||
      saved.attempt.signedXdr!==attempt.signedXdr||
      hasOtherAttempt(options.storage,attempt.preview.source))
      return {status:"blocked",reason:"Stored signed envelope changed or another payment is unresolved."};
    if (!await options.confirmWallet()||options.signal?.aborted)
      return {status:"blocked",reason:"Wallet account/network changed."};
    const prior=await reconcilePath(attempt,options);
    if(prior.status!=="pending"||prior.lookup!=="not_found")return prior;
    if(Date.now()>=Number(attempt.preview.maxTime)*1000)
      return {status:"pending",transactionHash:attempt.transactionHash,
        reason:"Envelope has expired. Check exact hash instead of resubmitting."};
    const seq=await readTestnetSourceSequence(attempt.preview.source,{
      fetchImpl:options.fetchImpl,signal:options.signal,
    });
    if(!seq.ok||BigInt(seq.sequence)+BigInt(1)!==BigInt(attempt.preview.sequence))
      return {status:"blocked",reason:"Sequence changed; do not broadcast a stale envelope."};
    if (!await options.confirmWallet()||options.signal?.aborted)
      return {status:"blocked",reason:"Wallet changed before broadcast."};
    const refreshed=readPathAttempt(options.storage,attempt.preview.source);
    if(refreshed.status!=="stored"||refreshed.attempt.attemptId!==attempt.attemptId||
      refreshed.attempt.signedXdr!==attempt.signedXdr)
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
        const body:unknown=await response.json();
        if(!record(body)||body.hash!==attempt.transactionHash)
          return {status:"pending",transactionHash:attempt.transactionHash,
            reason:"Horizon response was not bound to exact hash; check ledger."};
      }
    } catch {/* No automatic retry: network could already have accepted identical signed XDR. */}
    finally{clearTimeout(timeout);options.signal?.removeEventListener("abort",cancel);controller.abort();}
    return reconcilePath(marked,{fetchImpl:options.fetchImpl});
  },blocked,options.withLock);
}
