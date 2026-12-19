import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { parseAnchorToml, validateAnchorChallenge, TEST_ANCHOR_ORIGIN, signInTestAnchor } from "../src/lib/anchors/sep10";
import { readTestAnchorInfo } from "../src/lib/anchors/sep24-info";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import type { WalletProvider, WalletState } from "../src/wallet/types";

const server = Keypair.random(), client = Keypair.random();
const base = {
  webAuthEndpoint: TEST_ANCHOR_ORIGIN + "/auth",
  transferServer: TEST_ANCHOR_ORIGIN + "/sep24",
  signingKey: server.publicKey(),
};
const toml = `WEB_AUTH_ENDPOINT = "${base.webAuthEndpoint}"\nSIGNING_KEY = "${base.signingKey}"\nTRANSFER_SERVER_SEP0024 = "${base.transferServer}"`;
const now = Math.floor(Date.now() / 1000);
const nonce = Buffer.from(Uint8Array.from({length:48},(_,i)=>i+1)).toString("base64");
function challenge(opts: { amount?: boolean; account?: string; time?: number; sequence?: string; extra?: boolean } = {}) {
  const tx = new TransactionBuilder(new Account(server.publicKey(), opts.sequence ?? "-1"), {
    fee:"100", networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    timebounds: { minTime: (opts.time ?? now) - 60, maxTime: (opts.time ?? now) + 120 },
  }).addOperation(Operation.manageData({
    name:"testanchor.stellar.org auth", value:nonce, source:opts.account ?? client.publicKey(),
  }));
  if (opts.amount) tx.addOperation(Operation.payment({
    destination: client.publicKey(), asset: Asset.native(), amount:"1",
  }));
  if (opts.extra) tx.addOperation(Operation.manageData({
    name: "other", value:"nonce", source: client.publicKey(),
  }));
  const envelope = tx.build(); envelope.sign(server);
  return envelope.toXDR();
}

test("metadata is pinned to the test anchor and rejects arbitrary endpoints", () => {
  assert.deepEqual(parseAnchorToml(toml), base);
  assert.equal(parseAnchorToml(toml.replace(TEST_ANCHOR_ORIGIN, "https://evil.test")), null);
  assert.equal(parseAnchorToml(toml + "\nSIGNING_KEY = \""+base.signingKey+"\""), null);
  assert.equal(parseAnchorToml(toml.replace(base.signingKey,"S"+"A".repeat(55))), null);
});
test("SEP-10 challenge validation rejects account, network, operation and signature tampering", () => {
  const valid = challenge();
  const good = validateAnchorChallenge(valid, client.publicKey(), base, () => now);
  assert.equal(good.ok, true);
  for (const value of [challenge({account:Keypair.random().publicKey()}),
    challenge({extra:true}), challenge({amount:true}), challenge({time:now-500}),
    challenge({sequence:"0"}), valid.slice(0,-3)]) {
    assert.equal(validateAnchorChallenge(value,client.publicKey(),base,()=>now).ok,false);
  }
});
test("invalid SEP-10 challenge never reaches the wallet sign method", async () => {
  let signing = 0;
  const provider: WalletProvider = {
    isConnected: async () => ({isConnected:true}),
    getAddress: async () => ({address:client.publicKey()}),
    getNetwork: async () => ({network:"TESTNET",networkPassphrase:STELLAR_TESTNET_PASSPHRASE}),
    requestAccess: async () => ({address:client.publicKey()}),
    signTransaction: async () => {signing++;return {signedTxXdr:"",signerAddress:client.publicKey()};},
  };
  const state: WalletState = {status:"connected",error:null,account:{address:client.publicKey(),
    network:{network:"TESTNET",networkPassphrase:STELLAR_TESTNET_PASSPHRASE}}};
  const fakeFetch: typeof fetch = async (url) => {
    if (String(url).endsWith("stellar.toml")) return new Response(toml);
    return Response.json({transaction:"invalid"});
  };
  const res = await signInTestAnchor(client.publicKey(),provider,()=>state,{fetchImpl:fakeFetch});
  assert.equal(res.ok,false);
  assert.equal(signing,0);
});
test("strict read-only SEP-24 info displays published supported options", async () => {
  const fakeFetch: typeof fetch = async (url) =>
    String(url).endsWith("stellar.toml") ? new Response(toml) :
    Response.json({deposit:{USD:{enabled:true,min_amount:1,max_amount:100}},
      withdraw:{USD:{enabled:true,fee_fixed:2}}});
  const res = await readTestAnchorInfo(fakeFetch);
  assert.equal(res.ok,true);
  if (res.ok) assert.deepEqual(res.assets, [{
    asset:"USD",depositEnabled:true,withdrawalEnabled:true,
    depositMin:"1",depositMax:"100",withdrawalFee:"2",
  }]);
});
