import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { liveReport } from "../src/lib/stellar/live-report";

test("live report accepts only fixed outcomes and public hashes", () => {
  const key = Keypair.random();
  const tx = new TransactionBuilder(new Account(key.publicKey(), "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: Keypair.random().publicKey(),
        asset: Asset.native(),
        amount: "1",
      }),
    )
    .setTimeout(60)
    .build();
  tx.sign(key);
  for (const unsafe of [key.secret(), tx.toXDR()]) {
    assert.ok(liveReport("XLM", "failed", unsafe) === "XLM failed");
    assert.ok(liveReport(unsafe as "XLM", "failed") === "Invalid report");
  }
  assert.equal(
    liveReport("issued", "passed", "a".repeat(64)),
    "issued passed " + "a".repeat(64),
  );
});
