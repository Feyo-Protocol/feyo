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
  const { fetchTestnetAccountBalances } = await import("../src/lib/stellar/account-balances.js");
  let rpcRequests = 0;
  const fetchImpl: typeof fetch = async (url) => {
    if (String(url).endsWith("/ledgers?order=desc&limit=1")) return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 100, base_reserve_in_stroops: 5_000_000 }] } }), { status: 200 });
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

test("SDK-generated edge cases supplement (not replace) recorded parity", async () => {
  const { parseRpcAccount, parseRpcTrustline } = await import("../src/lib/stellar/rpc-accounts.js");
  const { Asset } = await import("@stellar/stellar-sdk");
  const other = Keypair.random();
  const asset = new Asset("EDGE", other.publicKey());
  const signer = new xdr.Signer({ key: xdr.SignerKey.signerKeyTypeEd25519(other.rawPublicKey()), weight: 3 });
  const liabilities = new xdr.Liabilities({ buying: BigInt(17), selling: BigInt(23) });
  const account = new xdr.AccountEntry({
    ...data.value, balance: BigInt(500000000), flags: 3, numSubEntries: 2,
    thresholds: Uint8Array.of(1, 2, 3, 4), signers: [signer],
    ext: xdr.AccountEntryExt.v1(new xdr.AccountEntryExtensionV1({ liabilities,
      ext: xdr.AccountEntryExtensionV1Ext.v2(new xdr.AccountEntryExtensionV2({
        numSponsored: 1, numSponsoring: 2, signerSponsoringIDs: [other.xdrPublicKey()], ext: xdr.AccountEntryExtensionV2Ext.v0(),
      })),
    })),
  });
  const parsed = parseRpcAccount(xdr.LedgerEntryData.account(account), address);
  assert.deepEqual(parsed.thresholds, { low_threshold: 2, med_threshold: 3, high_threshold: 4 });
  assert.deepEqual(parsed.signers[1], { key: other.publicKey(), weight: 3, type: "ed25519_public_key" });
  assert.deepEqual(parsed.flags, { auth_required: true, auth_revocable: true, auth_immutable: false, auth_clawback_enabled: false });
  assert.equal(parsed.num_sponsored, 1);
  assert.equal(parsed.num_sponsoring, 2);
  assert.equal(parsed.balances[0].buying_liabilities, "0.0000017");
  assert.equal(parsed.balances[0].selling_liabilities, "0.0000023");
  const trustline = new xdr.TrustLineEntry({
    accountId: key.xdrPublicKey(), asset: asset.toTrustLineXdrObject(), balance: BigInt(100), limit: BigInt(200),
    flags: 6, ext: xdr.TrustLineEntryExt.v1(new xdr.TrustLineEntryV1({ liabilities, ext: xdr.TrustLineEntryV1Ext.v0() })),
  });
  const line = parseRpcTrustline(xdr.LedgerEntryData.trustline(trustline), address, asset);
  assert.equal(line.is_authorized, false);
  assert.equal(line.is_authorized_to_maintain_liabilities, true);
  assert.equal(line.is_clawback_enabled, true);
  assert.equal(line.buying_liabilities, "0.0000017");
  assert.equal(line.selling_liabilities, "0.0000023");
  assert.throws(() => parseRpcAccount(xdr.LedgerEntryData.account(new xdr.AccountEntry({ ...account, flags: 16 })), address));
  assert.throws(() => parseRpcAccount(xdr.LedgerEntryData.account(new xdr.AccountEntry({ ...account, signers: [new xdr.Signer({ key: xdr.SignerKey.signerKeyTypeHashX(new Uint8Array(32)), weight: 1 })] })), address));
  assert.throws(() => parseRpcTrustline(xdr.LedgerEntryData.trustline(new xdr.TrustLineEntry({ ...trustline, flags: 8 })), address, asset));
});
