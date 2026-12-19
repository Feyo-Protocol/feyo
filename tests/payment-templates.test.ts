import assert from "node:assert/strict";
import { test } from "node:test";
import { addTemplate, checkTemplate, deleteTemplate, fillFromTemplate, parseTemplates, renameTemplate, serializeTemplates, templateLimit, type PaymentTemplate } from "../src/lib/payments/templates";

// Synthetic Testnet public keys; fixtures only.
const RECIPIENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ISSUER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const OTHER_ISSUER = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const base = { name: "Rent", recipient: RECIPIENT, amount: "12.50", asset: { type: "native" as const } };

test("templates keep the exact amount and survive a reload", () => {
  const added = addTemplate([], base);
  assert.ok(added.ok);
  assert.equal(added.value[0].amount, "12.5");
  const reloaded = parseTemplates(serializeTemplates(added.value));
  assert.deepEqual(reloaded, added.value);
  assert.equal(typeof reloaded[0].amount, "string");
});

test("validation refuses bad names, addresses, amounts and assets", () => {
  for (const bad of [
    { ...base, name: "" },
    { ...base, name: " padded " },
    { ...base, recipient: "nope" },
    { ...base, amount: "0" },
    { ...base, amount: 5 },
    { ...base, asset: { type: "issued", code: "USDC", issuer: "short" } },
    { ...base, asset: { type: "issued", code: "XLM", issuer: ISSUER } },
    { ...base, asset: "XLM" },
    null,
  ]) assert.equal(checkTemplate(bad).ok, false, JSON.stringify(bad));
});

test("names are unique, the limit holds, rename and delete work", () => {
  const first = addTemplate([], base);
  assert.ok(first.ok);
  assert.equal(addTemplate(first.value, base).ok, false);
  const renamed = renameTemplate(first.value, "Rent", "Flat");
  assert.ok(renamed.ok);
  assert.equal(renamed.value[0].name, "Flat");
  assert.equal(renameTemplate(first.value, "Missing", "Flat").ok, false);
  assert.deepEqual(deleteTemplate(renamed.value, "Flat"), []);
  let list: PaymentTemplate[] = [];
  for (let i = 0; i < templateLimit; i += 1) {
    const next = addTemplate(list, { ...base, name: `T${i}` });
    assert.ok(next.ok);
    list = next.value;
  }
  assert.equal(addTemplate(list, { ...base, name: "one more" }).ok, false);
});

test("damaged storage never blocks anything", () => {
  for (const raw of [null, "", "{broken", "[]", JSON.stringify({ version: 2, templates: [] }), JSON.stringify({ version: 1, templates: [{ ...base, amount: "1.0000000" }] }), JSON.stringify({ version: 1, templates: "x" }), "x".repeat(50_000)]) {
    assert.deepEqual(parseTemplates(raw), []);
  }
});

test("using a template only fills the form and never swaps an asset", () => {
  const issued = addTemplate([], { ...base, name: "Pay", asset: { type: "issued", code: "USDC", issuer: ISSUER } });
  assert.ok(issued.ok);
  const template = issued.value[0];
  const held = fillFromTemplate(template, [{ code: "USDC", issuer: ISSUER }], []);
  assert.ok(held.ok);
  assert.deepEqual(Object.keys(held.value).sort(), ["amount", "asset", "lookalikes", "recipient"]);
  const wrongIssuer = fillFromTemplate(template, [{ code: "USDC", issuer: OTHER_ISSUER }], []);
  assert.ok(!wrongIssuer.ok);
  assert.match(wrongIssuer.error.message, /no longer holds USDC/);
  const lookalike = RECIPIENT.slice(0, 4) + "A".repeat(48) + RECIPIENT.slice(-4);
  const warned = fillFromTemplate({ ...template, asset: { type: "native" } }, [], [{ label: "Landlord", address: lookalike }]);
  assert.ok(warned.ok);
  assert.deepEqual(warned.value.lookalikes, [{ label: "Landlord", address: lookalike }]);
  const differentSuffix = "GBBD" + "A".repeat(48) + "LFA5";
  const notWarned = fillFromTemplate({ ...template, asset: { type: "native" } }, [], [{ label: "Other", address: differentSuffix }]);
  assert.ok(notWarned.ok);
  assert.deepEqual(notWarned.value.lookalikes, []);
});
