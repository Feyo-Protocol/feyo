import { test } from "node:test";
import assert from "node:assert/strict";
import { exportBackup, previewRestore, applyRestore } from "../src/lib/backup";
import { contactKey } from "../src/lib/payments/contacts";

const password = "fixture-password-only";
const address = "GAAAAAAAEMKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ";
const contacts = JSON.stringify({ version: 1, contacts: [{ label: "Shop", address }] });
function store(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    get length() { return entries.size; },
    key: (i: number) => [...entries.keys()][i] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
}
const locks = { request: async (_name: string, _options: unknown, callback: () => unknown) => callback() } as unknown as LockManager;

test("backup uses fresh salt and nonce, restores exactly and ignores unrelated storage", async () => {
  const source = store({ [contactKey]: contacts, unrelated: "not exported" });
  const first = await exportBackup(source, password);
  const second = await exportBackup(source, password);
  assert.notEqual(first, second);
  assert.notEqual(JSON.parse(first).salt, JSON.parse(second).salt);
  assert.notEqual(JSON.parse(first).nonce, JSON.parse(second).nonce);
  assert.equal(first.includes(address), false);
  const target = store();
  const plan = await previewRestore(first, password, target);
  assert.equal(plan.entries.length, 1);
  assert.equal(target.length, 0);
  assert.equal(await applyRestore(plan, target, locks), 1);
  assert.equal(target.getItem(contactKey), contacts);
  assert.equal(target.getItem("unrelated"), null);
});

test("wrong password, truncated data, tampered ciphertext and unknown version refuse without writing", async () => {
  const file = await exportBackup(store({ [contactKey]: contacts }), password);
  const target = store();
  const tampered = JSON.parse(file);
  tampered.ciphertext = (tampered.ciphertext[0] === "A" ? "B" : "A") + tampered.ciphertext.slice(1);
  await assert.rejects(previewRestore(file, "incorrect-password", target));
  await assert.rejects(previewRestore(file.slice(0, -10), password, target));
  await assert.rejects(previewRestore(JSON.stringify(tampered), password, target));
  await assert.rejects(previewRestore(JSON.stringify({ ...JSON.parse(file), version: 9 }), password, target));
  assert.equal(target.length, 0);
});

test("restore requires a fresh preview and existing contact validator", async () => {
  const file = await exportBackup(store({ [contactKey]: contacts }), password);
  const target = store({ [contactKey]: JSON.stringify({ version: 1, contacts: [] }) });
  const plan = await previewRestore(file, password, target);
  assert.equal(plan.entries[0].action, "replace");
  target.setItem(contactKey, contacts);
  await assert.rejects(applyRestore(plan, target, locks));
  assert.equal(target.getItem(contactKey), contacts);
  await assert.rejects(exportBackup(store({ [contactKey]: '{"version":1,"contacts":[{}]}' }), password));
});

test("authenticated invalid records are skipped without importing unrelated storage", async () => {
  const encoder = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000 }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const raw = encoder.encode(JSON.stringify({ version: 1, records: { [contactKey]: '{"version":1,"contacts":[{}]}', unrelated: "forbidden" } }));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: encoder.encode("Feyo Testnet backup v1; PBKDF2-SHA256; AES-256-GCM") }, key, raw);
  const file = JSON.stringify({ version: 1, salt: Buffer.from(salt).toString("base64"), nonce: Buffer.from(nonce).toString("base64"), ciphertext: Buffer.from(ciphertext).toString("base64") });
  const target = store();
  const plan = await previewRestore(file, password, target);
  assert.equal(plan.skipped, 2);
  assert.equal(await applyRestore(plan, target, locks), 0);
  assert.equal(target.length, 0);
});
