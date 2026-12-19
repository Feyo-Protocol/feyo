import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, StrKey, nativeToScVal } from "@stellar/stellar-sdk";
import { deriveSmartAddress, parseSmartWallet, parseSacBalance, passkeyError } from "../src/lib/stellar/smart-wallet";
const payer = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(1)).publicKey();
const id = "AQIDBA";
test("Testnet smart address derivation binds credential and fee payer", () => {
  const address = deriveSmartAddress(payer, id);
  assert.ok(StrKey.isValidContract(address));
  assert.equal(deriveSmartAddress(payer, id), address);
  assert.notEqual(deriveSmartAddress(payer, "AQIDBQ"), address);
  assert.throws(() => deriveSmartAddress(address, id));
  const record = { version: 1, network: "TESTNET", rpId: "localhost", payer, address, credentialId: id, publicKey: "04" + "ab".repeat(64) };
  assert.deepEqual(parseSmartWallet({ ...record, secret: "ignored" }, "localhost"), record);
  assert.throws(() => parseSmartWallet({...record, address: payer}, "localhost"));
  assert.throws(() => parseSmartWallet(record, "other.example"));
});
test("SAC balance exact signed i128 parsing", () => {
  const x = (value: bigint) => nativeToScVal(value, { type: "i128" }).toXDR("base64");
  assert.equal(parseSacBalance(x(BigInt(1))), "0.0000001");
  assert.equal(parseSacBalance(x(BigInt("9223372036854775807"))), "922337203685.4775807");
  assert.throws(() => parseSacBalance(x(BigInt(-1))));
  assert.throws(() => parseSacBalance(nativeToScVal("not balance").toXDR("base64")));
});
test("prompt failure distinguishes cancellation, unsupported and generic failures", () => {
  assert.match(passkeyError(new DOMException("", "NotAllowedError")), /cancelled/);
  assert.match(passkeyError(new DOMException("", "NotSupportedError")), /unsupported/);
  assert.match(passkeyError(new Error("private details")), /failed/);
  assert.doesNotMatch(passkeyError(new Error("private details")), /private details/);
});
