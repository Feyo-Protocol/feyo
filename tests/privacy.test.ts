import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  deletePrivacyCategory,
  HIDE_BALANCES_STORAGE_KEY,
  PRIVACY_STORAGE_CATEGORIES,
  readHideBalances,
  readPrivacyStorageSnapshot,
  saveHideBalances,
  type PrivacyLocks,
} from "../src/lib/privacy";

class MemoryStorage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("every Feyo storage-key literal is covered by the privacy categories", () => {
  const registered = PRIVACY_STORAGE_CATEGORIES.flatMap(category => category.prefixes);
  const nonStorageLiterals = ["feyo.incoming.testnet.", "feyo.testnet."]; // BroadcastChannel and generic namespace prefixes, not storage keys.
  const literals = new Set<string>();
  for (const path of sourceFiles(resolve(process.cwd(), "src"))) {
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(/["'`](feyo\.[A-Za-z0-9_.-]+)/g)) literals.add(match[1]);
  }
  assert.ok(literals.has(HIDE_BALANCES_STORAGE_KEY));
  for (const literal of literals) {
    assert.ok(
      registered.some(prefix => literal.startsWith(prefix)) || nonStorageLiterals.includes(literal),
      `Unregistered Feyo storage key: ${literal}`,
    );
  }
});

test("the privacy page counts every known category and includes unknown Feyo keys without deleting them", () => {
  const storage = new MemoryStorage();
  storage.setItem("feyo.testnet.contacts.v1", JSON.stringify({ version: 1, contacts: [{ address: "public" }] }));
  storage.setItem("feyo.unknown.v1", "record");
  storage.setItem("feyo.testnet.sent-requests.v1", JSON.stringify({ version: 1, requests: [{}, {}] }));
  storage.setItem("feyo.testnet.bill-splits.v1", JSON.stringify({ version: 1, splits: [{}] }));
  storage.setItem("feyo.testnet.watched-accounts.v1", JSON.stringify([{}, {}, {}]));
  storage.setItem("feyo.testnet.watch-snapshot.v1", JSON.stringify([{}, {}, {}]));
  storage.setItem("feyo.counter.v1", JSON.stringify({ config: { recipient: "public", asset: "XLM" }, activeSaleId: null, sales: [{}, {}] }));
  const snapshot = readPrivacyStorageSnapshot(storage);
  assert.equal(snapshot.available, true);
  assert.equal(snapshot.categories.find(category => category.id === "sales-counter")?.count, 3);
  assert.equal(snapshot.categories.find(category => category.id === "contacts")?.count, 1);
  assert.equal(snapshot.categories.find(category => category.id === "unclassified")?.count, 1);
  assert.equal(snapshot.categories.find(category => category.id === "sent-requests")?.count, 2);
  assert.equal(snapshot.categories.find(category => category.id === "bill-splits")?.count, 1);
  assert.equal(snapshot.categories.find(category => category.id === "watched-accounts")?.count, 3);
  assert.ok(snapshot.categories.every(category => category.label && category.description));
});

test("unresolved attempts cannot be deleted from the privacy center", async () => {
  const storage = new MemoryStorage();
  const key = "feyo.testnet.payment-attempt.v1.GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
  storage.setItem(key, JSON.stringify({ signedXdr: "bearer authorization" }));
  const lockNames: string[] = [];
  const locks: PrivacyLocks = { request: async (name, _options, callback) => { lockNames.push(name); return callback(); } };
  const result = await deletePrivacyCategory(storage, "attempts", locks);
  assert.equal(result.ok, false);
  assert.notEqual(storage.getItem(key), null);
  assert.deepEqual(lockNames, []);
});

test("history deletion takes the payment account lock and backup lock", async () => {
  const storage = new MemoryStorage();
  const account = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
  const key = `feyo.testnet.payment-history.v1.${account}`;
  storage.setItem(key, JSON.stringify({ version: 1, entries: [{ transactionHash: "ab".repeat(32) }] }));
  const lockNames: string[] = [];
  const locks: PrivacyLocks = { request: async (name, _options, callback) => { lockNames.push(name); return callback(); } };
  const result = await deletePrivacyCategory(storage, "history", locks);
  assert.deepEqual(result, { ok: true, removedKeys: 1 });
  assert.equal(storage.getItem(key), null);
  assert.deepEqual(lockNames, ["feyo:testnet:backup", `feyo:testnet:submit:${account}`]);
});

test("deleting contacts also removes their addresses from saved groups", async () => {
  const storage = new MemoryStorage();
  const first = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
  const second = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";
  storage.setItem("feyo.testnet.contacts.v1", JSON.stringify({ version: 1, contacts: [{ label: "One", address: first }] }));
  storage.setItem("feyo.testnet.recipient-groups.v1", JSON.stringify({ version: 1, groups: [{ name: "Team", members: [first, second] }] }));
  const locks: PrivacyLocks = { request: async (_name, _options, callback) => callback() };
  const result = await deletePrivacyCategory(storage, "contacts", locks);
  assert.equal(result.ok, true);
  assert.equal(storage.getItem("feyo.testnet.contacts.v1"), null);
  assert.deepEqual(JSON.parse(storage.getItem("feyo.testnet.recipient-groups.v1")!).groups, [{ name: "Team", members: [] }]);
});

test("hide-balances preference is remembered, validated, and fails closed", () => {
  const storage = new MemoryStorage();
  assert.equal(readHideBalances(storage), false);
  assert.equal(saveHideBalances(storage, true), true);
  assert.equal(storage.getItem(HIDE_BALANCES_STORAGE_KEY), "hidden");
  assert.equal(readHideBalances(storage), true);
  assert.equal(saveHideBalances(storage, false), true);
  assert.equal(readHideBalances(storage), false);
  assert.equal(saveHideBalances({ setItem: () => { throw Error("blocked"); } }, true), false);
  assert.equal(readHideBalances({ getItem: () => { throw Error("blocked"); } }), false);
});
