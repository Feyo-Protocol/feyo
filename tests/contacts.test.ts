import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import {
  contactLimit,
  parseContacts,
  validContacts,
  validLabel,
  lookalikes,
} from "../src/lib/payments/contacts";
const address = "GAAAAAAAEMKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ";
const similar = "GAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ";
const contact = { address, label: "Adé" };
test("strict versioned storage ignores corrupt and duplicate entries", () => {
  for (const label of [
    "",
    "  ",
    "\u200B",
    "a\u202Eb",
    "b\nc",
    "x".repeat(49),
    "\u3164",
  ])
    assert.equal(validLabel(label), false);
  for (const raw of [
    null,
    "{",
    "null",
    JSON.stringify({ version: 2, contacts: [contact] }),
    JSON.stringify({ version: 1, contacts: [contact, contact] }),
  ])
    assert.deepEqual(parseContacts(raw), []);
  assert.deepEqual(
    parseContacts(JSON.stringify({ version: 1, contacts: [contact] })),
    [contact],
  );
  assert.equal(validContacts([{ ...contact, address: "GXXX" }]), false);
  const list = Array.from({ length: contactLimit + 1 }, (_, i) => ({
    label: "Note",
    address: StrKey.encodeEd25519PublicKey(Buffer.alloc(32, i)),
  }));
  assert.equal(validContacts(list), false);
  assert.ok(validContacts(list.slice(1)));
});
test("only unsaved valid lookalikes warn", () => {
  assert.deepEqual(lookalikes([contact], similar), [contact]);
  assert.deepEqual(
    lookalikes([contact, { ...contact, address: similar }], similar),
    [],
  );
  assert.deepEqual(
    lookalikes([contact], StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 12))),
    [],
  );
});
