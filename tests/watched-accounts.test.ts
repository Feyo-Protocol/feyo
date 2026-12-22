import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { compareWatchBalances } from "../src/lib/stellar/watch-balances";
import { validWatchedAccounts } from "../src/lib/stellar/watched-accounts";
import type { StellarAssetBalance } from "../src/lib/stellar/account-balances";

const address = (n: number) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n));
const native = (balance: string): StellarAssetBalance => ({ kind: "native", assetType: "native", code: "XLM", balance });
const issued = (balance: string, issuer: string): StellarAssetBalance => ({ kind: "issued", assetType: "credit_alphanum4", code: "USD", issuer, balance });

test("sums large and small balances exactly while keeping issuers separate", () => {
  const first = address(1), second = address(2);
  const result = compareWatchBalances([[native("900719925474099.0000001"), issued("1", first)], [native("0.0000001"), issued("2", second)]], []);
  assert.equal(result.find((row) => row.asset === "native:XLM")?.current, "900719925474099.0000002");
  assert.equal(result.find((row) => row.asset.endsWith(first))?.current, "1");
  assert.equal(result.find((row) => row.asset.endsWith(second))?.current, "2");
});

test("removed trustline remains visible as a negative change", () => {
  const issuer = address(3);
  const result = compareWatchBalances([[native("1")]], [[native("2"), issued("3.0000001", issuer)]]);
  assert.equal(result.find((row) => row.asset.endsWith(issuer))?.current, "0");
  assert.equal(result.find((row) => row.asset.endsWith(issuer))?.change, "-3.0000001");
});

test("rejects duplicate addresses, invalid names and oversized lists", () => {
  const a = { name: "Shop", address: address(1) };
  assert.equal(validWatchedAccounts(JSON.stringify([a])), true);
  assert.equal(validWatchedAccounts(JSON.stringify([a, a])), false);
  assert.equal(validWatchedAccounts(JSON.stringify([{ ...a, name: "bad\\nname" }])), false);
  assert.equal(validWatchedAccounts(JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ name: "x", address: address(i) })))), false);
});
