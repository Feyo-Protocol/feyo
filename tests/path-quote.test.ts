import assert from "node:assert/strict";
import {test} from "node:test";
import {findStrictReceivePaths,reviewStrictReceiveQuote} from "../src/lib/stellar/path-quote";
const source="GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const issuer="GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const native={type:"native" as const,code:"XLM" as const};
const issued={type:"issued" as const,code:"USD",issuer};
const at=1800000000000;
function row(send:"native"|"issued") {
  return {source_asset_type:send === "native"?"native":"credit_alphanum4",
    ...(send==="issued"?{source_asset_code:"USD",source_asset_issuer:issuer}:{}),
    source_amount:"2.1",destination_asset_type:"credit_alphanum4",
    destination_asset_code:"USD",destination_asset_issuer:issuer,
    destination_amount:"1.5",path:send==="native"?[{
      asset_type:"credit_alphanum4",asset_code:"USD",asset_issuer:issuer,
    }]:[]};
}
test("strict receive route parsing accepts native and issued sources from the payer's holdings",async()=>{
  let called=0;
  const fetchImpl:typeof fetch=async(url,options)=>{
    called++;
    const u=new URL(String(url));
    assert.equal(u.origin,"https://horizon-testnet.stellar.org");
    assert.equal(u.pathname,"/paths/strict-receive");
    assert.equal(u.searchParams.get("source_account"),source);
    assert.equal(u.searchParams.get("destination_asset_code"),"USD");
    assert.equal(options?.method,"GET");
    return Response.json({_embedded:{records:[row("native"),row("issued")]}});
  };
  const result=await findStrictReceivePaths(source,issued,"1.5",[native,issued],{fetchImpl,now:()=>at});
  assert.equal(result.ok,true);
  assert.equal(called,1);
  if(result.ok) {
    assert.deepEqual(result.routes.map(r=>r.sourceAsset),[native,issued]);
    const reviewed=reviewStrictReceiveQuote(result.routes[0],150,at+1000);
    assert.equal(reviewed.ok,true);
    if(reviewed.ok) {
      assert.equal(reviewed.quote.sendMax,"2.1315");
      assert.equal(reviewed.quote.destinationAmount,"1.5");
      assert.equal(reviewed.quote.expiresAt,at+30000);
    }
  }
});
test("no route, malformed asset and expired/too-high slippage fail closed",async()=>{
  const fetchImpl:typeof fetch=async()=>Response.json({_embedded:{records:[]}});
  const empty=await findStrictReceivePaths(source,issued,"1.5",[native],{fetchImpl});
  assert.equal(empty.ok,false);
  const malformed=await findStrictReceivePaths(source,issued,"1.5",[native],{
    fetchImpl:async()=>Response.json({_embedded:{records:[row("issued")]}}),
  });
  assert.equal(malformed.ok,false);
  const q={sourceAsset:native,sourceAmount:"2.1",destinationAsset:issued,
    destinationAmount:"1.5",path:[],quotedAt:at};
  assert.equal(reviewStrictReceiveQuote(q,501,at).ok,false);
  assert.equal(reviewStrictReceiveQuote(q,5,at+30000).ok,false);
});
