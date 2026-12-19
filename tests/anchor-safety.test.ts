import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { signInTestAnchor, validateAnchorChallenge } from "../src/lib/anchors/sep10";
import { readTestAnchorInfo } from "../src/lib/anchors/sep24-info";
import { confirmUnsignedPaymentReview, type UnsignedTestnetPaymentPreview } from "../src/lib/stellar/payment-preview";
import { signReviewedTestnetPayment } from "../src/wallet/payment-signing";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import type { WalletProvider, WalletState } from "../src/wallet/types";
const server=Keypair.random(),client=Keypair.random(),other=Keypair.random();
const account=client.publicKey(),at=Math.floor(Date.now()/1000);
const endpoints={webAuthEndpoint:"https://testanchor.stellar.org/auth",transferServer:"https://testanchor.stellar.org/sep24",signingKey:server.publicKey()};
const toml=`WEB_AUTH_ENDPOINT = "${endpoints.webAuthEndpoint}"\nSIGNING_KEY = "${endpoints.signingKey}"\nTRANSFER_SERVER_SEP0024 = "${endpoints.transferServer}"`;
function challenge(mode="valid") {
  const builder=new TransactionBuilder(new Account(server.publicKey(),mode==="sequence"?"0":"-1"),{fee:"100",networkPassphrase:mode==="network"?"Public Global Stellar Network ; September 2015":STELLAR_TESTNET_PASSPHRASE,
    timebounds:{minTime:mode==="future"?at+1000:at-30,maxTime:mode==="expired"?at-1:mode==="future"?at+1200:mode==="unbounded"?0:mode==="long"?at+1200:at+120}})
    .addOperation(mode==="payment"?Operation.payment({destination:account,asset:Asset.native(),amount:"1"}):Operation.manageData({name:mode==="domain"?"evil.test auth":"testanchor.stellar.org auth",value:Buffer.alloc(48,1).toString("base64"),source:mode==="account"?other.publicKey():account}));
  if(mode==="extra-source")builder.addOperation(Operation.manageData({name:"web_auth_domain",value:"testanchor.stellar.org",source:account}));
  if(mode==="mixed")builder.addOperation(Operation.payment({destination:account,asset:Asset.native(),amount:"1"}));
  const tx=builder.build();if(mode!=="unsigned")tx.sign(mode==="signature"?other:server);return tx.toXDR();
}
function fixture(value=challenge()) {
  const state:WalletState={status:"connected",error:null,account:{address:account,network:{network:"TESTNET",networkPassphrase:STELLAR_TESTNET_PASSPHRASE}}};
  const calls={sign:0,post:0};
  const provider:WalletProvider={isConnected:async()=>({isConnected:true}),requestAccess:async()=>({address:account}),getAddress:async()=>({address:account}),getNetwork:async()=>({network:"TESTNET",networkPassphrase:STELLAR_TESTNET_PASSPHRASE}),
    signTransaction:async raw=>{calls.sign++;const tx=TransactionBuilder.fromXDR(raw,STELLAR_TESTNET_PASSPHRASE);assert.ok(tx instanceof Transaction);tx.sign(client);return {signedTxXdr:tx.toXDR(),signerAddress:account};}};
  const fetchImpl:typeof fetch=async(input,init)=>{
    if(String(input).endsWith("stellar.toml"))return new Response(toml);
    if(init?.method==="POST"){calls.post++;return Response.json({token:"fixture-only-opaque-token"});}
    return Response.json({transaction:value});
  };
  return {state,calls,provider,fetchImpl};
}
for(const mode of ["sequence","payment","mixed","domain","account","extra-source","network","signature","unsigned","expired","future","unbounded","long"])
  test(`SEP10 ${mode} challenge is rejected before any wallet signature`,async()=>{
    const f=fixture(challenge(mode));const result=await signInTestAnchor(account,f.provider,()=>f.state,{fetchImpl:f.fetchImpl});
    assert.equal(result.ok,false);assert.equal(f.calls.sign,0);assert.equal(f.calls.post,0);
  });
test("SEP10 valid challenge signs only exact authentication data; payment and challenge signers remain separate",async()=>{
  const value=challenge();assert.equal(validateAnchorChallenge(value,account,endpoints).ok,true);
  const f=fixture(value);const result=await signInTestAnchor(account,f.provider,()=>f.state,{fetchImpl:f.fetchImpl});assert.equal(result.ok,true);assert.equal(f.calls.sign,1);assert.equal(f.calls.post,1);
  const preview={unsignedXdr:value,source:account} as UnsignedTestnetPaymentPreview;
  assert.equal(confirmUnsignedPaymentReview(preview,{acknowledged:true}).ok,false);
  const signed=await signReviewedTestnetPayment({preview,reviewedAt:new Date().toISOString()},f.provider,()=>f.state,{approved:true});
  assert.equal(signed.ok,false);assert.equal(f.calls.sign,1);
});
test("anchor cancellation ignores a late challenge and never signs or exchanges it",async()=>{
  const f=fixture();let release!:(value:Response)=>void;
  const held=new Promise<Response>(resolve=>{release=resolve;});
  const controller=new AbortController();
  const work=signInTestAnchor(account,f.provider,()=>f.state,{signal:controller.signal,fetchImpl:async input=>String(input).endsWith('stellar.toml')?new Response(toml):held});
  await new Promise(resolve=>setTimeout(resolve,10));controller.abort();assert.equal((await work).ok,false);
  release(Response.json({transaction:challenge()}));await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(f.calls.sign,0);assert.equal(f.calls.post,0);
});
test("anchor read deadline and streamed size cap refuse stalled or oversized bodies",async()=>{
  for(const fetchImpl of [async()=>new Promise<Response>(()=>{}),async()=>new Response(new ReadableStream({start(){}})),async()=>new Response("x".repeat(100001))]){
    const out=await readTestAnchorInfo(fetchImpl,undefined,20);assert.equal(out.ok,false);
  }
});
test("SEP24 rejects wrong field types, incoherent bounds, unsafe numbers and bad fees; shows zero and percentage fees exactly",async()=>{
  for(const fields of [{enabled:"yes"},{enabled:true,min_amount:"20",max_amount:"10"},{enabled:true,min_amount:9007199254740992},{enabled:true,fee_fixed:"-1"},{enabled:true,fee_percent:"100.1"}]){
    const result=await readTestAnchorInfo(async input=>String(input).endsWith('stellar.toml')?new Response(toml):Response.json({deposit:{USD:fields},withdraw:{}}));assert.equal(result.ok,false);
  }
  const result=await readTestAnchorInfo(async input=>String(input).endsWith('stellar.toml')?new Response(toml):Response.json({deposit:{USD:{enabled:true,min_amount:"0",max_amount:"10",fee_fixed:"0",fee_percent:"1.5"}},withdraw:{}}));
  assert.ok(result.ok);assert.equal(result.assets[0].depositMin,"0");assert.equal(result.assets[0].depositFeePercent,"1.5");
});
