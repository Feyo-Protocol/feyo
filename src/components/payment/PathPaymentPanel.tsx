"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { parsePaymentAmount } from "@/lib/payments/money";
import type { PaymentAsset } from "@/lib/payments/intent";
import { findStrictReceivePaths, reviewStrictReceiveQuote,
  type StrictReceiveRoute, type ReviewedPathQuote } from "@/lib/stellar/path-quote";
import { buildUnsignedStrictReceivePath, type PathPreview } from "@/lib/stellar/path-preview";
import { clearResolvedPath, pathAttemptStorageKey, readPathAttempt, persistSignedPath,
  submitPersistedPath, reconcilePath,
  type PathAttemptLookup, type PathOutcome } from "@/lib/stellar/path-attempt";
import type { StellarAssetBalance } from "@/lib/stellar/account-balances";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";
import { VerifiedPathReceipt } from "./VerifiedPathReceipt";
import { hasOtherTestnetAttempt, testnetAttemptStorageKeys } from "@/lib/stellar/attempt-keys";
import type { WalletAdapter } from "@/wallet/types";

const native: PaymentAsset = {type:"native",code:"XLM"};
function label(asset: PaymentAsset) {
  return asset.type==="native"?"XLM (native)":asset.code+" · "+asset.issuer;
}
function fromBalance(balance: StellarAssetBalance):PaymentAsset {
  return balance.kind==="native"?native:
    {type:"issued",code:balance.code,issuer:balance.issuer};
}
function store():Storage|null {
  try { return window.localStorage; } catch { return null; }
}
type Busy="idle"|"quoting"|"building"|"signing"|"checking"|"submitting";

/** Human-reviewed path payment, isolated from classic payment and SEP-10 flows. */
export function PathPaymentPanel({
  walletAdapter,source,balances,
}: {walletAdapter:WalletAdapter;source?:string;balances:StellarAssetBalance[]|null}) {
  const [destination,setDestination]=useState("");
  const [assetType,setAssetType]=useState<"native"|"issued">("native");
  const [code,setCode]=useState("");
  const [issuer,setIssuer]=useState("");
  const { hideBalances } = usePrivacySettings();
  const [amount,setAmount]=useState("");
  const [slippage,setSlippage]=useState("100");
  const [routes,setRoutes]=useState<StrictReceiveRoute[]>([]);
  const [chosen,setChosen]=useState<StrictReceiveRoute|null>(null);
  const [quote,setQuote]=useState<ReviewedPathQuote|null>(null);
  const [preview,setPreview]=useState<PathPreview|null>(null);
  const [ack,setAck]=useState(false);
  const [attempt,setAttempt]=useState<PathAttemptLookup>({status:"empty"});
  const [outcome,setOutcome]=useState<PathOutcome|null>(null);
  const [busy,setBusy]=useState<Busy>("idle");
  const [notice,setNotice]=useState("");
  const pending=useRef<AbortController|null>(null);
  const seq=useRef(0);
  const sourceAssets=useMemo(()=>{
    const list=(balances??[]).map(fromBalance);
    return list.length?list:[native];
  },[balances]);
  const target:PaymentAsset=assetType==="native"?native:
    {type:"issued",code,issuer};
  const reset=()=>{
    pending.current?.abort();
    seq.current++;
    setRoutes([]);setChosen(null);setQuote(null);setPreview(null);
    setAck(false);setNotice("");setBusy("idle");
  };
  useEffect(()=>{
    let active = true;
    const guard = seq;
    // Deferred to avoid a synchronous state update in an effect.
    const refresh = () => {
      if (!active || !source) return;
      const storage = store();
      setAttempt(storage
        ? readPathAttempt(storage, source)
        : {status:"invalid",reason:"Local storage unavailable."});
    };
    queueMicrotask(refresh);
    const changed = (event: StorageEvent) => {
      if (source && (event.key === null || testnetAttemptStorageKeys(source).includes(event.key))) {
        pending.current?.abort(); seq.current++; setBusy("idle"); setPreview(null); setAck(false); setOutcome(null); refresh();
        setNotice("Saved transaction data changed in another tab. Check the original hash before continuing.");
      }
    };
    window.addEventListener("storage",changed);
    return ()=>{active = false; pending.current?.abort(); guard.current++; window.removeEventListener("storage",changed);};
  },[source]);
  async function search() {
    if(!source)return;
    reset();
    const serial=++seq.current, controller=new AbortController();
    pending.current=controller;setBusy("quoting");
    const result=await findStrictReceivePaths(source,target,amount,sourceAssets,{signal:controller.signal});
    if(serial!==seq.current||controller.signal.aborted)return;
    setBusy("idle");
    if(result.ok)setRoutes(result.routes);
    else setNotice(result.reason);
  }
  async function build() {
    if(!chosen||!source)return;
    const reviewed=reviewStrictReceiveQuote(chosen,Number(slippage));
    if(!reviewed.ok){setNotice(reviewed.reason);return;}
    setQuote(reviewed.quote);setPreview(null);setAck(false);
    const serial=++seq.current,controller=new AbortController();
    pending.current=controller;setBusy("building");
    const result=await buildUnsignedStrictReceivePath(source,destination,reviewed.quote,{
      signal:controller.signal,
    });
    if(serial!==seq.current||controller.signal.aborted)return;
    setBusy("idle");
    if(result.ok)setPreview(result.preview);
    else setNotice(result.reason);
  }
  async function sign() {
    if(!preview||!ack||!source||attempt.status!=="empty")return;
    if (Date.now() >= preview.quote.expiresAt || Date.now() >= Number(preview.maxTime)*1000) {
      setNotice("The path quote or unsigned preview expired. Request a fresh quote.");
      setPreview(null);setAck(false);
      return;
    }
    const serial=++seq.current,controller=new AbortController(); pending.current=controller;
    setBusy("signing");setNotice("Reviewing source account and requesting your wallet approval…");
    const before=store();
    let occupied=true;
    try { occupied=!before||hasOtherTestnetAttempt(before,source,pathAttemptStorageKey(source))||readPathAttempt(before,source).status!=="empty"; } catch { /* Fail closed on storage read failure. */ }
    if (occupied) {
      setBusy("idle"); setNotice("Resolve existing transaction attempts before signing a path."); return;
    }
    const signed=await walletAdapter.signReviewedPath(preview,{approved:true,signal:controller.signal});
    if(serial!==seq.current)return;
    if(!signed.ok){setBusy("idle");setNotice(signed.reason);return;}
    const storage=store();
    if(!storage){setBusy("idle");setNotice("Local storage is unavailable; signed envelope discarded.");return;}
    const saved=await persistSignedPath(preview,signed.signedXdr,{storage,signal:controller.signal});
    if(serial!==seq.current)return;
    setBusy("idle");
    if(saved.ok){setAttempt({status:"stored",attempt:saved.attempt});setPreview(null);
      setNotice("Saved exact signed path locally. Nothing submitted.");}
    else setNotice(saved.reason??"Cannot save the signed payment.");
  }
  async function reconcile(submit:boolean) {
    if(attempt.status!=="stored"||busy!=="idle")return;
    const serial=++seq.current, current=attempt.attempt, controller=new AbortController();
    pending.current=controller;setBusy(submit?"submitting":"checking");
    const storage=store();
    if(!storage){setBusy("idle");setNotice("Local storage unavailable.");return;}
    const result=submit?await submitPersistedPath(current,{
      storage,confirmWallet:()=>walletAdapter.confirmActiveTestnetAccount(current.preview.source),
      signal:controller.signal,
    }):await reconcilePath(current,{signal:controller.signal});
    if(serial!==seq.current||controller.signal.aborted)return;
    setBusy("idle");setOutcome(previous=>previous?.status==="mismatched"&&!["verified","failed","expired"].includes(result.status)?previous:result);setAttempt(readPathAttempt(storage,current.preview.source));
  }
  async function clear() {
    if(attempt.status!=="stored"||!outcome||busy!=="idle")return;
    const storage=store();if(!storage)return;
    setBusy("checking");
    const cleared=await clearResolvedPath(storage,attempt.attempt.preview.source,outcome);
    setBusy("idle");
    if(cleared){setAttempt({status:"empty"});setOutcome(null);reset();}
    else setNotice("The current saved attempt has no matching independent resolution and remains stored.");
  }
  function cancel() { pending.current?.abort();seq.current++;setBusy("idle");setPreview(null);setAck(false);setNotice("Stopped waiting. Preserve any saved envelope and check its exact hash before taking further action."); }
  const expiry=quote?.expiresAt;
  return <section className="workspace-card path-panel" aria-labelledby="path-payment-title">
    <h2 id="path-payment-title">Strict-receive path payments</h2>
    <p>Stellar Testnet. Choose the exact asset and amount the recipient should receive.
      Horizon quotes possible source assets. No payment is signed or sent by searching.</p>
    {!source ? <p>Connect a Testnet wallet to discover paths.</p> : <>
      <p>Source: <code>{source}</code></p>
      <div className="draft-form">
        <label htmlFor="path-destination">Path recipient public address</label>
        <input id="path-destination" value={destination} onChange={e=>{reset();setDestination(e.target.value);}} placeholder="G…" />
        <label htmlFor="path-asset">Destination asset type</label>
        <select id="path-asset" value={assetType} onChange={e=>{reset();setAssetType(e.target.value==="issued"?"issued":"native");}}>
          <option value="native">Native XLM</option><option value="issued">Issued asset</option>
        </select>
        {assetType==="issued"&&<>
          <label htmlFor="path-code">Exact asset code</label>
          <input id="path-code" value={code} onChange={e=>{reset();setCode(e.target.value);}} maxLength={12}/>
          <label htmlFor="path-issuer">Full issuer public address</label>
          <input id="path-issuer" value={issuer} onChange={e=>{reset();setIssuer(e.target.value);}}/>
        </>}
        <label htmlFor="path-amount">Exact destination amount</label>
        <input id="path-amount" type={hideBalances ? "password" : "text"} value={amount} onChange={e=>{reset();setAmount(e.target.value);}} inputMode="decimal"/>
        <p>Source assets from connected wallet: {sourceAssets.map(label).join("; ")}.
          Code and full issuer identify an issued asset; token symbols alone do not.</p>
        <label htmlFor="path-slippage">Maximum slippage (basis points, 100 = 1%; up to 500 = 5%)</label>
        <input id="path-slippage" type="number" min={0} max={500} step={1}
          value={slippage} onChange={e=>{reset();setSlippage(e.target.value);}}/>
        <button type="button" className="refresh-button"
          disabled={busy!=="idle"||!parsePaymentAmount(amount).ok||attempt.status!=="empty"||!balances}
          onClick={()=>void search()}>{busy==="quoting"?"Searching…":"Find payment paths"}</button>
      </div>
      {routes.length>0&&<div>
        <h3>Quoted Testnet paths</h3>
        <p>Quotes expire after 30 seconds. Each price may change before the transaction executes.</p>
        {routes.map((r,i)=><button type="button" className="refresh-button" key={i}
          disabled={busy!=="idle"} onClick={()=>{setChosen(r);setQuote(null);setPreview(null);setAck(false);}}>
          Route {i+1}: send {r.sourceAmount} {label(r.sourceAsset)}
          {" → "}receive {r.destinationAmount} {label(r.destinationAsset)}
          {" via "}{r.path.length?r.path.map(label).join(" → "):"direct swap"}
          {chosen===r?" (selected)":""}
        </button>)}
      </div>}
      {chosen&&!preview&&<button type="button" className="refresh-button"
        disabled={busy!=="idle"} onClick={()=>void build()}>Build unsigned path payment for review</button>}
      {preview&&<div className="recipient-readiness__result" role="group"
        aria-label="Unsigned path payment preview">
        <h3>Unsigned · Not sent</h3>
        <dl>
          <dt>Network</dt><dd>Stellar Testnet</dd>
          <dt>Sender</dt><dd><code>{preview.source}</code></dd>
          <dt>Recipient</dt><dd><code>{preview.destination}</code></dd>
          <dt>Maximum debit</dt><dd>{preview.quote.sendMax} {label(preview.quote.sourceAsset)}</dd>
          <dt>Exact receive</dt><dd>{preview.quote.destinationAmount} {label(preview.quote.destinationAsset)}</dd>
          <dt>Path</dt><dd>{preview.quote.path.map(label).join(" → ")||"Direct"}</dd>
          <dt>Maximum fee</dt><dd>{preview.feeStroops} stroops</dd>
          <dt>Expires</dt><dd>{new Date(Number(preview.maxTime)*1000).toISOString()}</dd>
          <dt>Quote expires</dt><dd>{expiry?new Date(expiry).toISOString():"Unknown"}</dd>
          <dt>Signature count</dt><dd>0</dd>
        </dl>
        <details><summary>Unsigned XDR</summary><code>{preview.unsignedXdr}</code></details>
        <label><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/>
          I reviewed the exact destination, asset issuer, amount, path, maximum send,
          fee and expiry; signing will not submit this transaction.</label>
        <button type="button" className="create-draft-button"
          disabled={!ack||busy!=="idle"||attempt.status!=="empty"}
          onClick={()=>void sign()}>
          {busy==="signing"?"Waiting for wallet…":`Sign path in ${walletAdapter.name}`}
        </button>
      </div>}
      {attempt.status==="invalid"&&<p role="alert">{attempt.reason}</p>}
      {attempt.status==="stored"&&<section aria-label="Saved path attempt">
        <h3>{attempt.attempt.broadcastRequested?"Broadcast requested · Unverified":"Signed · Not submitted"}</h3>
        <p>Hash: <code>{attempt.attempt.transactionHash}</code></p>
        <p>Maximum source debit: {attempt.attempt.preview.quote.sendMax} {label(attempt.attempt.preview.quote.sourceAsset)}.
          Exact receive: {attempt.attempt.preview.quote.destinationAmount} {label(attempt.attempt.preview.quote.destinationAsset)}.
        </p>
        <p>Signing alone does not prove settlement. Check the exact hash before retrying.</p>
        <button className="refresh-button" type="button" disabled={busy!=="idle"}
          onClick={()=>void reconcile(false)}>Check exact hash</button>
        {(!outcome||["pending","blocked"].includes(outcome.status))&&
          <button className="refresh-button" type="button" disabled={busy!=="idle"}
            onClick={()=>void reconcile(true)}>
            {attempt.attempt.broadcastRequested?"Retry identical signed envelope":"Submit saved signed path"}
          </button>}
        {outcome&&<p role="status">
          {outcome.status==="verified"
            ? `Verified in ledger ${outcome.ledger}. Actual source debit ${outcome.sendAmount}; received ${outcome.receivedAmount}.`
            : outcome.reason}
        </p>}
        {outcome&&["verified","failed","expired"].includes(outcome.status)&&
          <button className="refresh-button" type="button" onClick={()=>void clear()}>
            Clear resolved signed path
          </button>}
      </section>}
      {busy!=="idle"&&<button type="button" className="refresh-button" onClick={cancel}>Stop path request</button>}
      {outcome?.status==="verified"&&<VerifiedPathReceipt evidence={outcome.evidence}/>}
      {notice&&<p role="status">{notice}</p>}
    </>}
    <p>Quotes are indicative and this browser cannot guarantee a path will succeed.
      Failure, rate limiting or an unavailable Horizon never count as settlement.
      Always inspect full asset issuers and recipient before authorizing.</p>
  </section>;
}
