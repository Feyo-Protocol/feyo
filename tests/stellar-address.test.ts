import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { isValidStellarDestinationAddress, isValidStellarPublicKey, parseStellarDestination } from "../src/lib/stellar/address";

const BASE = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";

function muxed(id: bigint): string {
  const idBytes = Buffer.alloc(8);
  idBytes.writeBigUInt64BE(id);
  return StrKey.encodeMed25519PublicKey(Buffer.concat([StrKey.decodeEd25519PublicKey(BASE), idBytes]));
}

test("Stellar destinations preserve G-addresses and decode muxed addresses without precision loss", () => {
  assert.deepEqual(parseStellarDestination(BASE), { address: BASE, baseAddress: BASE });
  assert.equal(isValidStellarPublicKey(BASE), true);

  assert.equal(muxed(BigInt(0)), "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUQ");
  for (const id of [BigInt(0), BigInt(420), BigInt("18446744073709551615")]) {
    const address = muxed(id);
    assert.equal(isValidStellarDestinationAddress(address), true);
    assert.deepEqual(parseStellarDestination(address), { address, baseAddress: BASE, muxedId: id.toString() });
    assert.equal(isValidStellarPublicKey(address), false, "muxed destinations are never wallet/source public keys");
  }
});

test("Stellar destination parsing rejects invalid M-addresses and non-account StrKeys", () => {
  const valid = muxed(BigInt(0));
  const last = valid.at(-1)!;
  const changed = valid.slice(0, -1) + (last === "A" ? "B" : "A");
  for (const value of ["", "S".repeat(56), "C".repeat(56), changed, null, 123, "W".repeat(69)]) {
    assert.equal(parseStellarDestination(value), null);
    assert.equal(isValidStellarDestinationAddress(value), false);
  }
});
