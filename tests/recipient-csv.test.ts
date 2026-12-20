import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { applyRestore, exportBackup, previewRestore } from "../src/lib/backup";
import { parsePaymentBatchCsv } from "../src/lib/payments/batch";
import { contactKey, contactLimit, parseContacts, type Contact } from "../src/lib/payments/contacts";
import { groupBatchCsv } from "../src/lib/payments/group-batch";
import { exportRecipientsCsv, mergeImport, RECIPIENT_CSV_MAX_ROWS, reviewRecipientsCsv } from "../src/lib/payments/recipient-csv";
import { groupFragment, groupFromFragment, groupKey, groupLimit, parseGroups, putGroup, readGroups, saveGroups, saveRecipients, validGroups } from "../src/lib/payments/recipient-groups";

const address = "GAAAAAAAEMKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ";
const similar = "GAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ";
const key = (seed: number) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, seed));
const people = (count: number): Contact[] => Array.from({ length: count }, (_, index) => ({ label: `Person ${index + 1}`, address: key(index + 1) }));
const review = (csv: string, contacts: Contact[] = []) => {
  const result = reviewRecipientsCsv(csv, contacts);
  assert.ok(result.ok, JSON.stringify(result));
  return result.rows;
};
function store(initial: Record<string, string> = {}, failOn?: string) {
  const entries = new Map(Object.entries(initial));
  return {
    get length() { return entries.size; },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (name: string) => entries.get(name) ?? null,
    setItem: (name: string, value: string) => { if (name === failOn) throw new Error("full"); entries.set(name, value); },
    removeItem: (name: string) => { entries.delete(name); },
  };
}
const contactsText = (contacts: Contact[]) => JSON.stringify({ version: 1, contacts });

test("export then import gives the same list, including quotes and formula-like labels", () => {
  const labels = ["Adé, Lagos", 'The "Shop"', "=1+1", "'=1+1", "''@x", "+44", "-5", "@handle", "＝x", "'quoted'", "plain"];
  const contacts = labels.map((label, index) => ({ label, address: key(index + 1) }));
  const csv = exportRecipientsCsv(contacts);
  const rows = review(csv);
  assert.ok(rows.every((row) => row.status === "new"));
  assert.deepEqual(mergeImport([], rows), contacts);
  assert.ok(review(csv, contacts).every((row) => row.status === "existing"));
});

test("no exported cell starts with a formula character", () => {
  const csv = exportRecipientsCsv(["=cmd", "+1", "-1", "@x", "|x", "%x", "＋1"].map((label, index) => ({ label, address: key(index + 1) })));
  for (const line of csv.slice(1).trim().split("\r\n")) assert.doesNotMatch(line, /(^|,)"?[=+\-@|%＝＋－＠]/);
});

test("rows are new, existing or invalid, with file row numbers and reasons", () => {
  const saved = [{ label: "Shop", address }];
  const rows = review([
    "address,label",
    `${address},Renamed`,
    "",
    `${key(1)},"Two\nlines"`,
    "GBAD,Bad",
    `${key(2)},Ok`,
    `${key(2)},Again`,
    `${key(3)}`,
  ].join("\n"), saved);
  assert.deepEqual(rows.map((row) => [row.rowNumber, row.status]), [[2, "existing"], [4, "invalid"], [6, "invalid"], [7, "new"], [8, "invalid"], [9, "invalid"]]);
  assert.match(rows[0].reason ?? "", /Already saved as “Shop”/);
  assert.match(rows[1].reason ?? "", /label/);
  assert.match(rows[2].reason ?? "", /not a valid Stellar/);
  assert.match(rows[4].reason ?? "", /Same address as row 7/);
  assert.match(rows[5].reason ?? "", /Expected 2 columns/);
  assert.deepEqual(mergeImport(saved, rows), [...saved, { label: "Ok", address: key(2) }]);
});

test("lookalikes of saved recipients and of earlier rows are reported", () => {
  assert.deepEqual(review(`label,address\nNew,${similar}`, [{ label: "Shop", address }])[0].lookalikes.map((item) => item.label), ["Shop"]);
  assert.deepEqual(review(`label,address\nFirst,${address}\nSecond,${similar}`)[1].lookalikes.map((item) => item.label), ["First"]);
});

test("file, row and recipient limits are enforced", () => {
  const full = review("label,address\n" + people(contactLimit + 1).map((item) => `${item.label},${item.address}`).join("\n"));
  assert.equal(full.filter((row) => row.status === "new").length, contactLimit);
  assert.match(full[contactLimit].reason ?? "", /Only 50/);
  const bad = (csv: string) => { const result = reviewRecipientsCsv(csv, []); assert.equal(result.ok, false); return result.ok ? "" : result.message; };
  assert.match(bad("label,address\n" + "x,y\n".repeat(RECIPIENT_CSV_MAX_ROWS + 1)), /at most 500/);
  assert.match(bad("x".repeat(100_001)), /100 KB/);
  assert.match(bad("name,address\na,b"), /label,address/);
  assert.match(bad(""), /label,address/);
  assert.match(bad("label,address\n"), /no recipients/);
  assert.match(bad('label,address\n"open,x'), /not closed/);
});

test("deleting a recipient removes it from its groups, and a failed write changes nothing", () => {
  const contacts = people(3);
  const storage = store({ [contactKey]: contactsText(contacts) });
  saveGroups(storage, [{ name: "Team", members: [key(1), key(2)] }, { name: "Solo", members: [key(1)] }]);
  saveRecipients(storage, contacts.slice(1));
  assert.deepEqual(JSON.parse(storage.getItem(groupKey) ?? "").groups, [{ name: "Team", members: [key(2)] }, { name: "Solo", members: [] }]);

  const before = { [contactKey]: contactsText(contacts), [groupKey]: JSON.stringify({ version: 1, groups: [{ name: "Team", members: [key(1)] }] }) };
  const failing = store(before, contactKey);
  assert.throws(() => saveRecipients(failing, contacts.slice(1)));
  assert.equal(failing.getItem(groupKey), before[groupKey]);
  assert.equal(failing.getItem(contactKey), before[contactKey]);
});

test("groups reject damage, duplicates and limits, and never show unsaved members", () => {
  const groups = [{ name: "Team", members: [key(1)] }];
  assert.equal(validGroups([...groups, { name: "team", members: [] }]), false);
  assert.equal(validGroups([{ name: "Team", members: [key(1), key(1)] }]), false);
  assert.equal(validGroups([{ name: "Team", members: ["GBAD"] }]), false);
  assert.deepEqual(parseGroups("{", people(1)), []);
  assert.deepEqual(parseGroups(JSON.stringify({ version: 1, groups }), []), [{ name: "Team", members: [] }]);
  assert.equal(putGroup(groups, { name: "TEAM", members: [key(2)] }).ok, false);
  assert.equal(putGroup(groups, { name: "Empty", members: [] }).ok, false);
  assert.deepEqual(putGroup(groups, { name: "Crew", members: [key(2)] }, "Team"), { ok: true, groups: [{ name: "Crew", members: [key(2)] }] });
  const many = Array.from({ length: groupLimit }, (_, index) => ({ name: `Group ${index}`, members: [key(1)] }));
  assert.equal(putGroup(many, { name: "One more", members: [key(1)] }).ok, false);
  assert.equal(groupFromFragment(groupFragment("Team & co #1")), "Team & co #1");
  assert.equal(groupFromFragment("#group=%"), null);
});

test("group rows get every batch check", () => {
  const rows = [{ address: key(1), amount: "1.5" }, { address: key(2), amount: "2" }];
  const good = parsePaymentBatchCsv(groupBatchCsv(rows, "XLM"));
  assert.ok(good.ok);
  assert.deepEqual(good.ok && good.batch.rows.map((row) => [row.destination, row.amount]), [[key(1), "1.5"], [key(2), "2"]]);
  for (const amount of ["", "0", "-1", "1.12345678", `1,XLM\n${key(3)},5`, '1"']) assert.equal(parsePaymentBatchCsv(groupBatchCsv([{ address: key(1), amount }], "XLM")).ok, false, amount);
  assert.equal(parsePaymentBatchCsv(groupBatchCsv(rows, "USDC")).ok, false);
});

test("backup and restore include groups", async () => {
  const contacts = people(2);
  const source = store({ [contactKey]: contactsText(contacts) });
  saveGroups(source, [{ name: "Team", members: [key(1), key(2)] }]);
  const file = await exportBackup(source, "fixture-password-only");
  const target = store();
  const locks = { request: async (_name: string, _options: unknown, run: () => unknown) => run() } as unknown as LockManager;
  assert.equal(await applyRestore(await previewRestore(file, "fixture-password-only", target), target, locks), 2);
  assert.deepEqual(parseContacts(target.getItem(contactKey)), contacts);
  assert.deepEqual(readGroups(target), [{ name: "Team", members: [key(1), key(2)] }]);
});
