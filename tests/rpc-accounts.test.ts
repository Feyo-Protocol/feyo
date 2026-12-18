import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { accountLedgerKey, readRpcAccount, stroopsToDecimal } from "../src/lib/stellar/rpc-accounts";
import { parseTestnetAccountBalances } from "../src/lib/stellar/account-balances";
const key = Keypair.random();
const address = key.publicKey();
const data = xdr.LedgerEntryData.account(new xdr.AccountEntry({
  accountId: key.xdrPublicKey(), balance: BigInt("123456789012345"), seqNum: BigInt(11), numSubEntries: 0,
  inflationDest: null, flags: 0, homeDomain: "", thresholds: Uint8Array.of(1, 1, 1, 1), signers: [], ext: xdr.AccountEntryExt.v0(),
}));
const entry = { key: accountLedgerKey(address).toXDR("base64"), xdr: data.toXDR("base64"), lastModifiedLedgerSeq: 99 };
function fixture(entries: unknown[]): typeof fetch {
  return async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { latestLedger: 100, entries } }));
}
test("RPC exact account decoding agrees with Horizon native balance parser", async () => {
  const rpc = await readRpcAccount(address, [], fixture([entry]));
  assert.equal(rpc.status, "found");
  if (rpc.status !== "found") return;
  assert.equal(rpc.ledger, 100);
  assert.equal(rpc.completePortfolio, false);
  assert.equal(rpc.account.sequence, "11");
  assert.deepEqual(parseTestnetAccountBalances(rpc.account, address), parseTestnetAccountBalances({ account_id: address, balances: [{ asset_type: "native", balance: "12345678.9012345" }] }, address));
  assert.equal(stroopsToDecimal(BigInt("1")), "0.0000001");
});
test("RPC missing and malformed entries are distinct", async () => {
  assert.equal((await readRpcAccount(address, [], fixture([]))).status, "not_found");
  await assert.rejects(readRpcAccount(address, [], fixture([{ ...entry, xdr: "bad" }])));
  await assert.rejects(readRpcAccount(address, [], fixture([{ ...entry, key: "unexpected" }])));
});

test("balance read falls back only on Horizon network failure or server errors", async () => {
  const { fetchTestnetAccountBalances } = await import("../src/lib/stellar/account-balances");
  let rpcRequests = 0;
  const fetchImpl: typeof fetch = async (url) => {
    if (String(url).includes("horizon-testnet")) return new Response(null, { status: 503 });
    rpcRequests++;
    return fixture([entry])(url);
  };
  const result = await fetchTestnetAccountBalances(address, { fetchImpl });
  assert.ok(result.ok);
  assert.equal(result.value.rpcLedger, 100);
  assert.equal(rpcRequests, 1);
  const missing = await fetchTestnetAccountBalances(address, {
    fetchImpl: async (url) => {
      if (String(url).includes("horizon-testnet")) return new Response(null, { status: 404 });
      rpcRequests++;
      return fixture([entry])(url);
    },
  });
  assert.ok(!missing.ok);
  assert.equal(missing.error.code, "unfunded_account");
  assert.equal(rpcRequests, 1);
});
