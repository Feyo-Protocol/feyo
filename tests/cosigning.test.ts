import { test } from "node:test";
import assert from "node:assert/strict";
import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { combineCosignatures } from "../src/lib/stellar/cosigning";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
const signers = [Keypair.random(), Keypair.random(), Keypair.random()];
const source = signers[0].publicKey();
const account = { account_id: source, sequence: "10", thresholds: { med_threshold: 2 }, signers: signers.map(key => ({ type: "ed25519_public_key", key: key.publicKey(), weight: 1 })) };
const now = BigInt(1800000000);
const unsigned = new TransactionBuilder(new Account(source, "10"), { fee: "100", networkPassphrase: STELLAR_TESTNET_PASSPHRASE, timebounds: { minTime: Number(now), maxTime: Number(now + BigInt(3600)) } }).addOperation(Operation.payment({ destination: signers[2].publicKey(), amount: "1", asset: Asset.native() })).build().toXDR();
function signed(key: Keypair, envelope = unsigned) {
  const tx = TransactionBuilder.fromXDR(envelope, STELLAR_TESTNET_PASSPHRASE);
  assert.ok(tx instanceof Transaction);
  tx.sign(key);
  return tx.toXDR();
}
test("cosigning computes exact threshold and canonical order", () => {
  const a = signed(signers[0]), b = signed(signers[1]);
  assert.equal(combineCosignatures(unsigned, [a], account, now).ready, false);
  const combined = combineCosignatures(unsigned, [a, b], account, now);
  assert.equal(combined.ready, true);
  assert.equal(combined.weight, 2);
  assert.equal(combined.signedXdr, combineCosignatures(unsigned, [b, a], account, now).signedXdr);
});
test("cosigning rejects duplicate, unknown, removed and stale signers", () => {
  const a = signed(signers[0]), b = signed(signers[1]);
  assert.throws(() => combineCosignatures(unsigned, [a, a], account, now));
  assert.throws(() => combineCosignatures(unsigned, [signed(Keypair.random())], account, now));
  assert.throws(() => combineCosignatures(unsigned, [a, b], { ...account, signers: [account.signers[0], account.signers[2]] }, now));
  assert.throws(() => combineCosignatures(unsigned, [a], { ...account, sequence: "11" }, now));
  assert.throws(() => combineCosignatures(unsigned, [a], account, now + BigInt(3601)));
});
