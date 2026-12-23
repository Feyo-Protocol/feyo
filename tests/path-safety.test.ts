import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { reviewStrictReceiveQuote } from "../src/lib/stellar/path-quote";
import { buildUnsignedStrictReceivePath, signReviewedPath } from "../src/lib/stellar/path-preview";
import { clearResolvedPath, isVerifiedPathEvidence, persistSignedPath, readPathAttempt, reconcilePath, submitPersistedPath } from "../src/lib/stellar/path-attempt";
import type { PaymentAsset } from "../src/lib/payments/intent";
import { pathAttemptStorageKey } from "../src/lib/stellar/attempt-keys";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import type { WalletProvider, WalletState } from "../src/wallet/types";
const native: PaymentAsset = {type:"native",code:"XLM"};
const usd: PaymentAsset = {type:"issued",code:"USD",issuer:Keypair.random().publicKey()};
const eur: PaymentAsset = {type:"issued",code:"EUR",issuer:Keypair.random().publicKey()};
const lock = async <T>(_name:string,work:()=>Promise<T>) => work();
const fields = (a:PaymentAsset,prefix=""):Record<string,string> => a.type==="native" ? {[prefix+"asset_type"]:"native"} :
  {[prefix+"asset_type"]:a.code.length<=4?"credit_alphanum4":"credit_alphanum12",[prefix+"asset_code"]:a.code,[prefix+"asset_issuer"]:a.issuer};
function store() { const entries=new Map<string,string>();return {getItem:(key:string)=>entries.get(key)??null,setItem:(key:string,value:string)=>{entries.set(key,value);},removeItem:(key:string)=>{entries.delete(key);}}; }
async function fixture(sourceAsset:PaymentAsset=native) {
  const signer=Keypair.random(),source=signer.publicKey(),destination=Keypair.random().publicKey(),now=Date.now();
  const reviewed=reviewStrictReceiveQuote({sourceAsset,sourceAmount:"2",destinationAsset:usd,destinationAmount:"1",path:[],quotedAt:now},100,now);assert.ok(reviewed.ok);
  const state={posts:0,ledger:"absent",closedAt:new Date(now+400000).toISOString(),ledgerSequence:99,hash:"",spent:"2",received:"1",opId:"123456",max:"2.02",mutate:(body:Record<string,unknown>,address:string)=>{void body;void address;},fee:"100",throwPost:false};
  const account=(address:string):Record<string,unknown>=>{
    const balances:Record<string,unknown>[]=[{asset_type:"native",balance:"100",selling_liabilities:"0"},
      ...[usd,eur].map(a=>({...fields(a),balance:"10",selling_liabilities:"0",buying_liabilities:"0",limit:"100",is_authorized:true}))];
    const result={account_id:address,sequence:"1000",subentry_count:0,num_sponsoring:0,num_sponsored:0,data:{},thresholds:{med_threshold:1},signers:[{key:address,type:"ed25519_public_key",weight:1}],balances};
    state.mutate(result,address);return result;
  };
  const fetchImpl:typeof fetch=async(input,init)=>{
    const url=new URL(String(input));
    if(init?.method==="POST") {state.posts++;assert.ok(new URLSearchParams(String(init.body)).get("tx")===signedXdr);state.ledger="verified";if(state.throwPost)throw Error("response lost after acceptance");return Response.json({hash:state.hash});}
    if(url.pathname==="/fee_stats")return Response.json({last_ledger_base_fee:state.fee,fee_charged:{p70:state.fee}});
    if(url.pathname==="/ledgers")return Response.json({_embedded:{records:[{sequence:state.ledgerSequence,closed_at:state.closedAt,base_reserve_in_stroops:5000000}]}});
    if(url.pathname.startsWith("/accounts/"))return Response.json(account(url.pathname.split("/").pop()!));
    if(state.ledger==="absent")return new Response(null,{status:404});
    if(state.ledger==="unavailable")return new Response(null,{status:503});
    if(url.pathname.endsWith("/operations"))return Response.json({_embedded:{records:[{id:state.opId,type:"path_payment_strict_receive",transaction_hash:state.hash,transaction_successful:true,
      source_account:source,from:source,to:destination,...fields(sourceAsset,"source_"),...fields(usd),source_amount:state.spent,source_max:state.max,amount:state.received,path:[]}]}});
    return Response.json({hash:state.hash,source_account:source,successful:state.ledger!=="failed",operation_count:1,ledger:99,created_at:new Date(now).toISOString()});
  };
  let signedXdr="";
  const built=await buildUnsignedStrictReceivePath(source,destination,reviewed.quote,{fetchImpl,now:()=>now});assert.ok(built.ok,built.ok?"":built.reason);
  const tx=TransactionBuilder.fromXDR(built.preview.unsignedXdr,STELLAR_TESTNET_PASSPHRASE);assert.ok(tx instanceof Transaction);tx.sign(signer);signedXdr=tx.toXDR();
  const storage=store(),saved=await persistSignedPath(built.preview,signedXdr,{storage,now:()=>new Date(now),withLock:lock});assert.ok(saved.ok);
  state.hash=saved.attempt.transactionHash;
  return {state,source,destination,sourceAsset,now,quote:reviewed.quote,preview:built.preview,signer,signedXdr,storage,attempt:saved.attempt,fetchImpl};
}
for(const asset of [native,eur])test(`path ${asset.code}-to-USD saves, submits original hash and produces trusted receipt evidence`,async()=>{
  const f=await fixture(asset);f.state.throwPost=true;
  const options={storage:f.storage,fetchImpl:f.fetchImpl,confirmWallet:async()=>true,withLock:lock};
  f.storage.setItem("feyo.testnet.network-epoch.v1",JSON.stringify({ version: 1, networkPassphrase: "Test SDF Network ; September 2015", highestLedger: 1, observedAt: "2100-01-01T00:00:00Z", resetDetectedAt: "2100-01-01T00:00:00Z" }));
  const preReset=await submitPersistedPath(f.attempt,options);assert.equal(preReset.status,"blocked");assert.match(preReset.status==="blocked"?preReset.reason:"",/before the reset/);assert.equal(f.state.posts,0);
  f.storage.removeItem("feyo.testnet.network-epoch.v1");
  const outcome=await submitPersistedPath(f.attempt,options);assert.equal(outcome.status,"verified");assert.equal(f.state.posts,1);
  if(outcome.status!=="verified")return;
  assert.ok(isVerifiedPathEvidence(outcome.evidence));assert.equal(isVerifiedPathEvidence({...outcome.evidence}),false);
  assert.equal(outcome.evidence.sourceAsset.code,asset.code);assert.equal(outcome.evidence.destinationAsset.code,"USD");
  assert.equal(outcome.evidence.sendMax,"2.02");assert.equal(outcome.evidence.sendAmount,"2");assert.equal(outcome.evidence.receivedAmount,"1");
  assert.equal((await submitPersistedPath(f.attempt,options)).status,"verified");assert.equal(f.state.posts,1,"never POST again once original hash is verified");
  assert.equal(await clearResolvedPath(f.storage,f.source,{...outcome},{withLock:lock}),false);
  assert.equal(await clearResolvedPath(f.storage,f.source,outcome,{withLock:lock}),true);
});
test("path verifier refuses lower receive, higher debit, wrong maximum, missing operation ID and provider uncertainty",async()=>{
  for(const change of ["received","spent","max","opId","unavailable"]){
    const f=await fixture();f.state.ledger="verified";
    if(change==="received")f.state.received="0.9";if(change==="spent")f.state.spent="2.03";if(change==="max")f.state.max="99";if(change==="opId")f.state.opId="";if(change==="unavailable")f.state.ledger="unavailable";
    const out=await reconcilePath(f.attempt,{fetchImpl:f.fetchImpl});assert.notEqual(out.status,"verified");
    assert.equal(await clearResolvedPath(f.storage,f.source,out,{withLock:lock}),false);assert.equal(readPathAttempt(f.storage,f.source).status,"stored");
  }
});
test("invalid ledger date/sequence and early ledger never clear expiry; real later-ledger proof binds exact attempt",async()=>{
  for(const mode of ["invalid","early","sequence","valid"]){
    const f=await fixture();if(mode==="invalid")f.state.closedAt="not-a-date";if(mode==="early")f.state.closedAt=new Date(f.now).toISOString();if(mode==="sequence")f.state.ledgerSequence=0;
    const out=await reconcilePath(f.attempt,{fetchImpl:f.fetchImpl,now:()=>new Date(f.now+500000)});
    assert.equal(out.status,mode==="valid"?"expired":"pending");
    assert.equal(await clearResolvedPath(f.storage,f.source,"expired",{withLock:lock}),false);
    if(mode==="valid"){
      const key=pathAttemptStorageKey(f.source),raw=f.storage.getItem(key)!;f.storage.setItem(key,raw.replace(f.attempt.attemptId,"replacement-id"));
      assert.equal(await clearResolvedPath(f.storage,f.source,out,{withLock:lock}),false);f.storage.setItem(key,raw);
      assert.equal(await clearResolvedPath(f.storage,f.source,out,{withLock:lock}),true);
    }else assert.equal(await clearResolvedPath(f.storage,f.source,out,{withLock:lock}),false);
  }
});
test("fresh path readiness blocks changed memo, reserve, liabilities, capacity, fee, sequence and signing authority before POST",async()=>{
  for(const mode of ["memo","reserve","liabilities","capacity","fee","sequence","signer","issued-liabilities","unauthorized"]){
    const f=await fixture(mode==="issued-liabilities"?eur:native);
    f.state.mutate=(body,address)=>{
      const rows=body.balances as Record<string,unknown>[];
      if(address===f.destination&&mode==="memo")body.data={"config.memo_required":"MQ=="};
      if(address===f.source&&mode==="reserve")rows[0].balance="2.5";
      if(address===f.source&&mode==="liabilities")rows[0].selling_liabilities="99";
      if(address===f.destination&&mode==="capacity")rows[1].limit="10";
      if(address===f.source&&mode==="sequence")body.sequence="1001";
      if(address===f.source&&mode==="signer")body.thresholds={med_threshold:2};
      if(address===f.source&&mode==="issued-liabilities")rows[2].selling_liabilities="9";
      if(address===f.destination&&mode==="unauthorized")rows[1].is_authorized=false;
    };
    if(mode==="fee")f.state.fee="200";
    const out=await submitPersistedPath(f.attempt,{storage:f.storage,fetchImpl:f.fetchImpl,withLock:lock,confirmWallet:async()=>true});
    assert.equal(out.status,"blocked",mode);assert.equal(f.state.posts,0);assert.equal(readPathAttempt(f.storage,f.source).status,"stored");
    const rebuilt=await buildUnsignedStrictReceivePath(f.source,f.destination,f.quote,{fetchImpl:f.fetchImpl,now:()=>f.now});
    if(mode!=="fee"&&mode!=="sequence")assert.equal(rebuilt.ok,false,mode);
  }
});
test("changed path, maximum and source/destination asset are refused after wallet signing",async()=>{
  const f=await fixture(eur);
  const state:WalletState={status:"connected",error:null,account:{address:f.source,network:{network:"TESTNET",networkPassphrase:STELLAR_TESTNET_PASSPHRASE}}};
  for(const mode of ["path","maximum","asset"]){
    const provider:WalletProvider={isConnected:async()=>({isConnected:true}),getAddress:async()=>({address:f.source}),requestAccess:async()=>({address:f.source}),getNetwork:async()=>state.account!.network,
      signTransaction:async()=>{
        const tx=new TransactionBuilder(new Account(f.source,"1000"),{fee:f.preview.feeStroops,networkPassphrase:STELLAR_TESTNET_PASSPHRASE,timebounds:{minTime:Number(f.preview.minTime),maxTime:Number(f.preview.maxTime)}})
          .addOperation(Operation.pathPaymentStrictReceive({sendAsset:mode==="asset"?Asset.native():new Asset(eur.code,eur.type==="issued"?eur.issuer:undefined),sendMax:mode==="maximum"?"9":f.quote.sendMax,destination:f.destination,destAsset:new Asset(usd.code,usd.type==="issued"?usd.issuer:undefined),destAmount:"1",path:mode==="path"?[Asset.native()]:[]})).build();tx.sign(f.signer);return {signedTxXdr:tx.toXDR(),signerAddress:f.source};
      }};
    const result=await signReviewedPath(f.preview,provider,()=>state,{approved:true,fetchImpl:f.fetchImpl,now:()=>f.now});assert.equal(result.ok,false,mode);
  }
});
test("path cancellation and deadlines settle stalled fetch/body without clearing or POST",async()=>{
  const f=await fixture();
  for(const fetchImpl of [async()=>new Promise<Response>(()=>{}),async()=>new Response(new ReadableStream({start(){}}))]){
    const result=await reconcilePath(f.attempt,{fetchImpl,timeoutMs:20});assert.equal(result.status,"pending");
    assert.equal(await clearResolvedPath(f.storage,f.source,result,{withLock:lock}),false);
    const controller=new AbortController();const work=reconcilePath(f.attempt,{fetchImpl,signal:controller.signal});controller.abort();
    assert.equal((await work).status,"pending");
  }
});
