import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { revokedPoolShares, readStatementRevocations } from "../src/lib/stellar/statement-revocations";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
const issuer = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(4));
const trustor = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(5));
const other = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(6));
const pool = "ab".repeat(32), second = "cd".repeat(32);
function state(owner: Keypair, id: string, balance: string) {
  return xdr.LedgerEntryChange.ledgerEntryState(new xdr.LedgerEntry({
    lastModifiedLedgerSeq: 1,
    data: xdr.LedgerEntryData.trustline(new xdr.TrustLineEntry({
      accountId: owner.xdrAccountId(), asset: xdr.TrustLineAsset.assetTypePoolShare(new xdr.PoolId(Buffer.from(id, "hex"))),
      balance: xdr.Int64.fromString(balance), limit: xdr.Int64.fromString("9223372036854775807"), flags: 1, ext: xdr.TrustLineEntryExt.v0(),
    })), ext: xdr.LedgerEntryExt.v0(),
  }));
}
function removed(owner: Keypair, id: string) {
  return xdr.LedgerEntryChange.ledgerEntryRemoved(xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({
    accountId: owner.xdrAccountId(), asset: xdr.TrustLineAsset.assetTypePoolShare(new xdr.PoolId(Buffer.from(id, "hex"))),
  })));
}
test("pool revocation uses affected trustor's removed share ledger entries, including multiple pools", () => {
  const changes = [state(trustor, pool, "123"), removed(trustor, pool), state(trustor, second, "555"), removed(trustor, second), state(other, pool, "999"), removed(other,pool)];
  assert.deepEqual([...revokedPoolShares(changes, trustor.publicKey())], [[pool, BigInt(123)], [second, BigInt(555)]]);
  assert.deepEqual([...revokedPoolShares(changes, issuer.publicKey())], []);
  assert.throws(() => revokedPoolShares([removed(trustor,pool)], trustor.publicKey()), /preceding/);
});
test("exact RPC metadata attributes revocation to trustor, never issuer; missing evidence is unknown", async () => {
  const tx = new TransactionBuilder(new Account(issuer.publicKey(),"0"),{fee:"100",networkPassphrase:STELLAR_TESTNET_PASSPHRASE})
    .addOperation(Operation.setTrustLineFlags({ trustor:trustor.publicKey(), asset:new Asset("USD",issuer.publicKey()), flags:{ authorized:false, authorizedToMaintainLiabilities:false } })).setTimeout(300).build();
  const hash = Buffer.from(tx.hash()).toString("hex");
  const meta = xdr.TransactionMeta.operations([new xdr.OperationMeta({ changes:[state(trustor,pool,"123"),removed(trustor,pool)] })]).toXDR("base64");
  const rows = [{successful:true, hash, ledger:1, paging_token:"4294971392", created_at:"2026-12-19T01:00:00Z", envelope_xdr:tx.toXDR()}];
  const fixture = async () => new Response(JSON.stringify({jsonrpc:"2.0",id:1,result:{status:"SUCCESS",ledger:1,envelopeXdr:tx.toXDR(),resultMetaXdr:meta}}));
  const signal = new AbortController().signal;
  const valid = await readStatementRevocations(rows,trustor.publicKey(),fixture as typeof fetch,signal);
  assert.equal(valid.entries[0].deltaStroops,-BigInt(123));
  assert.equal(valid.unknownEffects.length,0);
  const issuerResult = await readStatementRevocations(rows,issuer.publicKey(),fixture as typeof fetch,signal);
  assert.equal(issuerResult.entries.length,0);assert.ok(issuerResult.understood.has("4294971393"));
  const missing = await readStatementRevocations(rows,trustor.publicKey(),(async () => new Response("{}",{status:404})) as typeof fetch,signal);
  assert.equal(missing.entries.length,0);assert.equal(missing.unknownEffects.length,1);
  for (const mismatch of [{ txHash: "0".repeat(64) }, { ledger: 2 }, { ledger: "1" }]) {
    const inconsistent = await readStatementRevocations(rows,trustor.publicKey(),(async () => Response.json({ jsonrpc:"2.0",id:1,result:{status:"SUCCESS",ledger:1,envelopeXdr:tx.toXDR(),resultMetaXdr:meta,...mismatch} })) as typeof fetch,signal);
    assert.equal(inconsistent.entries.length,0);assert.equal(inconsistent.unknownEffects.length,1);
  }
  for (const mismatch of [{ ledger: 0 }, { ledger: 2 }, { paging_token: "4294971393" }, { paging_token: "-1" }]) {
    let reads=0;
    const inconsistent=await readStatementRevocations([{...rows[0],...mismatch}],trustor.publicKey(),(async()=>{reads++;return fixture();}) as typeof fetch,signal);
    assert.equal(inconsistent.entries.length,0);assert.equal(inconsistent.unknownEffects.length,1);assert.equal(reads,0);
  }
});
