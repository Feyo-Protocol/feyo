import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addLabel, assignLabel, deleteLabel, emptyLabelStore, labelName, labelTotals,
  labeledStatementCsv, operationKey, parseLabelStore, renameLabel, serializeLabelStore,
} from "../src/lib/payments/transaction-labels";
import { reconcileStatement, type StatementAsset, type StatementEntry } from "../src/lib/stellar/statement";
import { exportBackup, previewRestore } from "../src/lib/backup";
import { labelStorageKey } from "../src/lib/payments/transaction-labels";

const xlm: StatementAsset = { type: "native", code: "XLM" };
const usdc: StatementAsset = { type: "issued", code: "USDC", issuer: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ" };
const entry = (operationId: string, asset: StatementAsset, delta: bigint): StatementEntry => ({
  id: `${operationId}-1:0`, operationId, asset, deltaStroops: delta,
  createdAt: "2026-12-18T10:00:00Z", operation: "account_credited", details: "fixture",
});

test("label totals add up to the statement total, with a No label bucket", () => {
  let store = addLabel(emptyLabelStore(), "Rent")!;
  store = addLabel(store, "Salary")!;
  const rent = store.labels[0].id, salary = store.labels[1].id;
  // One transaction, two operations: labels are per operation, not per hash.
  store = assignLabel(store, operationKey("100"), rent, "December rent")!;
  store = assignLabel(store, operationKey("101"), salary, "")!;
  const statement = reconcileStatement(
    [entry("100", xlm, -BigInt(30_000_000)), entry("101", xlm, BigInt(100_000_000)),
     entry("102", xlm, -BigInt(5_000_000)), entry("103", usdc, BigInt(7))],
    [{ asset: xlm, stroops: BigInt(50_000_000) }, { asset: usdc, stroops: BigInt(0) }],
    [{ asset: xlm, stroops: BigInt(115_000_000) }, { asset: usdc, stroops: BigInt(7) }],
    [],
  );
  assert.equal(statement.reconciled, true);
  const totals = labelTotals(statement, store);
  for (const position of statement.positions) {
    const mine = totals.filter((t) => t.asset.code === position.asset.code);
    assert.equal(mine.reduce((sum, t) => sum + t.moneyInStroops, BigInt(0)), position.creditsStroops);
    assert.equal(mine.reduce((sum, t) => sum + t.moneyOutStroops, BigInt(0)), position.debitsStroops);
  }
  assert.equal(totals.find((t) => t.label === "Rent")?.moneyOutStroops, BigInt(30_000_000));
  assert.equal(totals.find((t) => t.label === "No label" && t.asset.code === "XLM")?.moneyOutStroops, BigInt(5_000_000));
});

test("labels survive a reload round-trip and reject corrupt data", () => {
  let store = addLabel(emptyLabelStore(), "Rent")!;
  store = assignLabel(store, operationKey("100"), store.labels[0].id, "=not a formula here")!;
  const restored = parseLabelStore(serializeLabelStore(store));
  assert.deepEqual(restored, store);
  assert.equal(labelName(restored, operationKey("100")), "Rent");
  assert.deepEqual(parseLabelStore("{broken"), emptyLabelStore());
  assert.deepEqual(parseLabelStore(JSON.stringify({ version: 1, labels: [], assignments: { "op:1": { labelId: "ghost", note: "" } } })), emptyLabelStore());
  assert.equal(addLabel(store, "rent"), null);
  assert.equal(assignLabel(store, "bad key", null, ""), null);
});

test("renaming and deleting a label updates its transactions", () => {
  let store = addLabel(emptyLabelStore(), "Rent")!;
  const id = store.labels[0].id;
  store = assignLabel(store, operationKey("100"), id, "keep this note")!;
  store = renameLabel(store, id, "Housing")!;
  assert.equal(labelName(store, operationKey("100")), "Housing");
  store = deleteLabel(store, id);
  assert.equal(labelName(store, operationKey("100")), "No label");
  assert.equal(store.assignments[operationKey("100")].note, "keep this note");
});

test("labeled CSV carries labels and notes and neutralizes formulas", () => {
  let store = addLabel(emptyLabelStore(), "=Rent")!;
  store = assignLabel(store, operationKey("100"), store.labels[0].id, "@SUM(A1:A2)")!;
  const statement = reconcileStatement([entry("100", xlm, -BigInt(10))], [], [], []);
  const csv = labeledStatementCsv(statement, store);
  assert.match(csv, /"'=Rent"/);
  assert.match(csv, /"'@SUM\(A1:A2\)"/);
  assert.match(csv, /LABEL TOTAL/);
});

test("labels are included in encrypted backup and restore", async () => {
  const account = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  let store = addLabel(emptyLabelStore(), "Rent")!;
  store = assignLabel(store, operationKey("100"), store.labels[0].id, "private")!;
  const records = new Map([[labelStorageKey(account), serializeLabelStore(store)]]);
  const storage = {
    length: records.size,
    key: (i: number) => [...records.keys()][i] ?? null,
    getItem: (key: string) => records.get(key) ?? null,
  };
  const file = await exportBackup(storage, "correct horse battery staple");
  const plan = await previewRestore(file, "correct horse battery staple", { getItem: () => null });
  assert.equal(plan.skipped, 0);
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.entries[0].key, labelStorageKey(account));
  assert.equal(parseLabelStore(plan.entries[0].value).labels[0].name, "Rent");
});
