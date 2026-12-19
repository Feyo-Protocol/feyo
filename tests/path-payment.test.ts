import assert from "node:assert/strict";
import { test } from "node:test";
import {Keypair,TransactionBuilder} from "@stellar/stellar-sdk";
import {buildUnsignedStrictReceivePath,decodeUnsignedPathXdr} from "../src/lib/stellar/path-preview";
import {persistSignedPath,readPathAttempt,reconcilePath,submitPersistedPath} from "../src/lib/stellar/path-attempt";
import { claimAttemptStorageKey, paymentAttemptStorageKey, paymentBatchAttemptStorageKey, pathAttemptStorageKey, hasOtherTestnetAttempt, testnetAttemptStorageKeys } from "../src/lib/stellar/attempt-keys";
import {exportBackup, previewRestore, applyRestore} from "../src/lib/backup";
import {reviewStrictReceiveQuote,type StrictReceiveRoute} from "../src/lib/stellar/path-quote";
const source=Keypair.random(),dest=Keypair.random();
const now=Date.now();
const native={type:"native" as const,code:"XLM" as const};
const quote:StrictReceiveRoute={sourceAsset:native,sourceAmount:"2",
  destinationAsset:native,destinationAmount:"1",path:[],quotedAt:now};
const result=reviewStrictReceiveQuote(quote,100,now);
assert.ok(result.ok);
const reviewed=result.quote;
const payer={subentry_count:0,num_sponsoring:0,num_sponsored:0,account_id:source.publicKey(),sequence:"1000",
  balances:[{asset_type:"native",balance:"100.0000000",selling_liabilities:"0"}],
  thresholds:{med_threshold:1},
  signers:[{key:source.publicKey(),type:"ed25519_public_key",weight:1}]};
const payee={account_id:dest.publicKey(),
  balances:[{asset_type:"native",balance:"5.0000000"}],data:{}};
const fees={last_ledger_base_fee:"100",fee_charged:{p70:"200"}};
const horizon:typeof fetch=async(url,options)=>{
  const u=new URL(String(url));
  if(options?.method==="POST")throw Error("No live transaction should be sent by this fixture.");
  if(u.pathname.endsWith(source.publicKey()))return Response.json(payer);
  if(u.pathname.endsWith(dest.publicKey()))return Response.json(payee);
  if(u.pathname==="/ledgers")return Response.json({_embedded:{records:[{sequence:99,base_reserve_in_stroops:5000000}]}});
  if(u.pathname==="/fee_stats")return Response.json(fees);
  return new Response(null,{status:404});
};
class FakeStorage{
  memory=new Map<string,string>();
  get length(){return this.memory.size;}
  key(index:number){return [...this.memory.keys()][index]??null;}
  getItem(key:string){return this.memory.get(key)??null;}
  setItem(key:string,value:string){this.memory.set(key,value);}
  removeItem(key:string){this.memory.delete(key);}
}
const withLock=async<T>(_name:string,work:()=>Promise<T>)=>work();
test("unsigned path is decoded to exact approved source, max debit and destination",async()=>{
  const res=await buildUnsignedStrictReceivePath(source.publicKey(),dest.publicKey(),reviewed,
    {fetchImpl:horizon,now:()=>now});
  assert.equal(res.ok,true);
  if(!res.ok)return;
  const decoded=decodeUnsignedPathXdr(res.preview.unsignedXdr);
  assert.ok(decoded);
  assert.equal(decoded.source,source.publicKey());
  assert.equal(decoded.destination,dest.publicKey());
  assert.equal(decoded.sendMax,"2.02");
  assert.equal(decoded.destinationAmount,"1");
  assert.equal(decoded.transaction.operations[0].type,"pathPaymentStrictReceive");
});
test("v3 path persistence preserves signed envelope and rejects tampered storage",async()=>{
  const res=await buildUnsignedStrictReceivePath(source.publicKey(),dest.publicKey(),reviewed,
    {fetchImpl:horizon,now:()=>now});
  assert.equal(res.ok,true);
  if(!res.ok)return;
  const tx=TransactionBuilder.fromXDR(res.preview.unsignedXdr,"Test SDF Network ; September 2015");
  tx.sign(source);
  const storage=new FakeStorage();
  const saved=await persistSignedPath(res.preview,tx.toXDR(),{
    storage:storage as unknown as Storage,now:()=>new Date(now),withLock,
  });
  assert.equal(saved.ok,true);
  if(!saved.ok)return;
  assert.equal(readPathAttempt(storage as unknown as Storage,source.publicKey()).status,"stored");
  assert.equal((await reconcilePath(saved.attempt,{fetchImpl:horizon})).status,"pending");
  const key="feyo.testnet.path-attempt.v3."+source.publicKey();
  storage.memory.set(key,storage.getItem(key)!.replace('"sendMax":"2.02"','"sendMax":"20"'));
  assert.equal(readPathAttempt(storage as unknown as Storage,source.publicKey()).status,"invalid");
});
test("submitted path never counts as verified when actual debit exceeds sendMax",async()=>{
  const res=await buildUnsignedStrictReceivePath(source.publicKey(),dest.publicKey(),reviewed,
    {fetchImpl:horizon,now:()=>now});
  assert.equal(res.ok,true);
  if(!res.ok)return;
  const tx=TransactionBuilder.fromXDR(res.preview.unsignedXdr,"Test SDF Network ; September 2015");
  tx.sign(source);
  const storage=new FakeStorage();
  const saved=await persistSignedPath(res.preview,tx.toXDR(),{
    storage:storage as unknown as Storage,now:()=>new Date(now),withLock,
  });
  assert.equal(saved.ok,true);
  if(!saved.ok)return;
  const h=saved.attempt.transactionHash;
  let emitted = 0;
  const mock:typeof fetch=async(url, options)=>{
    if (options?.method === "POST") { emitted++; throw Error("Reconciliation must not broadcast."); }
    const path=new URL(String(url)).pathname;
    if(path.endsWith("/operations"))return Response.json({_embedded:{records:[{
      type:"path_payment_strict_receive",transaction_hash:h,transaction_successful:true,
      from:source.publicKey(),source_account:source.publicKey(),to:dest.publicKey(),
      source_asset_type:"native",asset_type:"native",source_amount:"3",amount:"1",
    }]}});
    return Response.json({hash:h,source_account:source.publicKey(),operation_count:1,
      ledger:567,created_at:new Date(now).toISOString(),successful:true});
  };
  const verdict=await reconcilePath(saved.attempt,{fetchImpl:mock});
  assert.equal(verdict.status,"mismatched");
  assert.equal(emitted,0);
});

test("path persistence and submission refuse every other unresolved transaction kind", async () => {
  const res = await buildUnsignedStrictReceivePath(source.publicKey(), dest.publicKey(), reviewed,
    {fetchImpl:horizon, now:()=>now});
  assert.ok(res.ok);
  const tx = TransactionBuilder.fromXDR(res.preview.unsignedXdr, "Test SDF Network ; September 2015");
  tx.sign(source);
  const account = source.publicKey();
  const ownKey = pathAttemptStorageKey(account);
  for (const key of [paymentAttemptStorageKey(account), claimAttemptStorageKey(account), paymentBatchAttemptStorageKey(account)]) {
    const storage = new FakeStorage();
    storage.setItem(key, "invalid unresolved record");
    assert.equal((await persistSignedPath(res.preview, tx.toXDR(), { storage, now:()=>new Date(now), withLock })).ok, false);
    assert.equal(storage.getItem(ownKey), null);
    storage.removeItem(key);
    const saved = await persistSignedPath(res.preview, tx.toXDR(), { storage, now:()=>new Date(now), withLock });
    assert.ok(saved.ok);
    storage.setItem(key, "invalid unresolved record");
    let requests = 0;
    const result = await submitPersistedPath(saved.attempt, {
      storage, withLock, confirmWallet: async()=>true,
      fetchImpl: async()=>{ requests++; throw Error("No network request expected"); },
    });
    assert.equal(result.status, "blocked");
    assert.equal(requests, 0);
    assert.equal(readPathAttempt(storage, account).status, "stored");
  }
});

test("an unresolved path blocks other attempt kinds, including invalid records", () => {
  const account = source.publicKey();
  const storage = new FakeStorage();
  const pathKey = pathAttemptStorageKey(account);
  storage.setItem(pathKey, "invalid record");
  for (const key of testnetAttemptStorageKeys(account).filter(key=>key!==pathKey)) {
    assert.equal(hasOtherTestnetAttempt(storage, account, key), true);
  }
  assert.equal(hasOtherTestnetAttempt(storage, account, pathKey), false);
});

test("encrypted backups preserve valid path attempts and block conflicting restores", async () => {
  const res = await buildUnsignedStrictReceivePath(source.publicKey(), dest.publicKey(), reviewed,
    {fetchImpl:horizon, now:()=>now});
  assert.ok(res.ok);
  const tx = TransactionBuilder.fromXDR(res.preview.unsignedXdr, "Test SDF Network ; September 2015");
  tx.sign(source);
  const storage = new FakeStorage(), account = source.publicKey();
  const saved = await persistSignedPath(res.preview, tx.toXDR(), {storage, now:()=>new Date(now), withLock});
  assert.ok(saved.ok);
  const pathKey = pathAttemptStorageKey(account);
  const password = "fixture-password-only";
  const file = await exportBackup(storage, password);
  const locks = { request: async (_name: string, _options: unknown, callback: () => unknown) => callback() } as unknown as LockManager;
  const target = new FakeStorage();
  const plan = await previewRestore(file, password, target);
  assert.equal(plan.entries[0].action, "add");
  assert.equal(await applyRestore(plan, target, locks), 1);
  assert.equal(target.getItem(pathKey), storage.getItem(pathKey));
  const conflicting = new FakeStorage();
  conflicting.setItem(claimAttemptStorageKey(account), "unresolved record");
  const blocked = await previewRestore(file, password, conflicting);
  assert.equal(blocked.entries[0].action, "blocked");
  assert.equal(await applyRestore(blocked, conflicting, locks), 0);
  assert.equal(conflicting.getItem(pathKey), null);
});
