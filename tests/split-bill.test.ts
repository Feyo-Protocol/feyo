import assert from "node:assert/strict";
import test from "node:test";
import { parsePaymentRequestFragment } from "../src/lib/payments/request";
import {
  addBillSplit,
  confirmShareMatch,
  createBillSplit,
  deleteBillSplit,
  evaluateSplitProgress,
  parseBillSplits,
  readBillSplits,
  rejectShareMatch,
  serializeBillSplits,
  unconfirmShareMatch,
  writeBillSplits,
} from "../src/lib/payments/split-bill";
import type { IncomingPayment } from "../src/lib/stellar/incoming-payments";

const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const payer1 = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const payer2 = "GDMTVHLWJTHSUDMZVVMXXH6VJHA2ZV3HNG5LYNAZ6RTWB7GISM6PGTUV";
const issuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const otherIssuer = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";

function payment(opId: string, amount: string, overrides: Partial<IncomingPayment> = {}): IncomingPayment {
  return {
    operationId: opId,
    pagingToken: opId,
    transactionHash: opId.padStart(64, "a"),
    from: payer1,
    to: destination,
    amount,
    asset: { type: "native", code: "XLM" },
    createdAt: "2026-12-21T12:00:00.000Z",
    ...overrides,
  };
}

test("equal split distributes remainder stroops deterministically and keeps exact total", () => {
  const created = createBillSplit({
    mode: "equal",
    title: "Dinner",
    destination,
    totalAmount: "10",
    names: ["Alice", "Bob", "Carol"],
  }, { splitId: "split-dinner-1", shareIds: ["share-a-1", "share-b-2", "share-c-3"] });
  assert.ok(created.ok);
  const { split } = created;
  assert.equal(split.remainderStroops, "1");
  assert.equal(split.shares[0].amount, "3.3333334");
  assert.equal(split.shares[0].remainderStroops, "1");
  assert.equal(split.shares[1].amount, "3.3333333");
  assert.equal(split.shares[1].remainderStroops, "0");
  assert.equal(split.shares[2].amount, "3.3333333");
  assert.equal(split.shares[2].remainderStroops, "0");

  const sumStroops = split.shares.reduce((sum, s) => sum + BigInt(s.amountStroops), BigInt(0));
  assert.equal(sumStroops.toString(), split.totalStroops);

  // Names stay strictly local and never appear in generated request links.
  const progress = evaluateSplitProgress(split, []);
  for (const view of progress.shares) {
    assert.ok(!view.requestFragment.includes("Alice"));
    assert.ok(!view.requestFragment.includes("Bob"));
    assert.ok(!view.requestFragment.includes("Carol"));
    assert.ok(!view.requestFragment.includes("Dinner"));
    assert.ok(parsePaymentRequestFragment(view.requestFragment).ok);
  }
});

test("very small totals split down to 1 stroop per person and reject impossible splits", () => {
  const exactThreeStroops = createBillSplit({
    mode: "equal",
    destination,
    totalAmount: "0.0000003",
    names: ["A", "B", "C"],
  });
  assert.ok(exactThreeStroops.ok);
  assert.deepEqual(exactThreeStroops.split.shares.map((s) => s.amount), ["0.0000001", "0.0000001", "0.0000001"]);
  assert.equal(exactThreeStroops.split.remainderStroops, "0");

  const fiveStroopsFourWays = createBillSplit({
    mode: "equal",
    destination,
    totalAmount: "0.0000005",
    names: ["A", "B", "C", "D"],
  });
  assert.ok(fiveStroopsFourWays.ok);
  assert.deepEqual(fiveStroopsFourWays.split.shares.map((s) => s.amount), ["0.0000002", "0.0000001", "0.0000001", "0.0000001"]);
  assert.equal(fiveStroopsFourWays.split.remainderStroops, "1");

  const tooSmall = createBillSplit({
    mode: "equal",
    destination,
    totalAmount: "0.0000002",
    names: ["A", "B", "C"],
  });
  assert.equal(tooSmall.ok, false);
});

test("custom splits require exact stroop sum and preserve issued assets", () => {
  const mismatch = createBillSplit({
    mode: "custom",
    destination,
    totalAmount: "10",
    shares: [
      { name: "Alice", amount: "4.0000001" },
      { name: "Bob", amount: "6" },
    ],
  });
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) assert.match(mismatch.message, /0\.0000001/);

  const valid = createBillSplit({
    mode: "custom",
    title: "Rent",
    destination,
    asset: { code: "USDC", issuer },
    totalAmount: "100.5",
    shares: [
      { name: "Alice", amount: "60.25" },
      { name: "Bob", amount: "40.25" },
    ],
  });
  assert.ok(valid.ok);
  assert.deepEqual(valid.split.asset, { code: "USDC", issuer });
  assert.equal(valid.split.shares[0].amount, "60.25");
  assert.equal(valid.split.shares[1].amount, "40.25");
});

test("two equal shares and one incoming payment show only one possible match", () => {
  const created = createBillSplit({
    mode: "equal",
    destination,
    totalAmount: "10",
    names: ["Alice", "Bob"],
  }, { splitId: "split-equal-1", shareIds: ["share-1a", "share-2b"] });
  assert.ok(created.ok);

  const singlePayment = payment("1001", "5.0000000");
  const progressOne = evaluateSplitProgress(created.split, [singlePayment]);
  assert.equal(progressOne.shares[0].status, "possible_match");
  assert.equal(progressOne.shares[0].possibleMatch?.operationId, "1001");
  assert.equal(progressOne.shares[1].status, "unpaid");
  assert.equal(progressOne.shares[1].possibleMatch, null);
  assert.equal(progressOne.confirmedFormatted, "0");
  assert.equal(progressOne.possibleMatchFormatted, "5");
  assert.equal(progressOne.remainingToConfirmFormatted, "10");

  // Rejecting on Alice allows the payment to match Bob instead, still only once.
  const afterReject = rejectShareMatch(created.split, "share-1a", "1001");
  const progressAfterReject = evaluateSplitProgress(afterReject, [singlePayment]);
  assert.equal(progressAfterReject.shares[0].status, "unpaid");
  assert.equal(progressAfterReject.shares[1].status, "possible_match");
  assert.equal(progressAfterReject.shares[1].possibleMatch?.operationId, "1001");

  // Confirming Bob's match moves 5 XLM to confirmed and leaves 5 XLM to confirm;
  // Alice still cannot reuse Bob's confirmed operationId.
  const afterConfirm = confirmShareMatch(afterReject, "share-2b", singlePayment);
  const progressConfirmed = evaluateSplitProgress(afterConfirm, [singlePayment]);
  assert.equal(progressConfirmed.shares[0].status, "unpaid");
  assert.equal(progressConfirmed.shares[1].status, "confirmed");
  assert.equal(progressConfirmed.confirmedFormatted, "5");
  assert.equal(progressConfirmed.remainingToConfirmFormatted, "5");

  // A second distinct payment matches Alice.
  const secondPayment = payment("1002", "5.0000000", { from: payer2 });
  const progressBoth = evaluateSplitProgress(afterConfirm, [singlePayment, secondPayment]);
  assert.equal(progressBoth.shares[0].status, "possible_match");
  assert.equal(progressBoth.shares[0].possibleMatch?.operationId, "1002");
  assert.equal(progressBoth.shares[1].status, "confirmed");

  // Undoing confirmation restores matching state cleanly.
  const unconfirmed = unconfirmShareMatch(afterConfirm, "share-2b");
  assert.equal(unconfirmed.shares[1].confirmedPayment, undefined);
});

test("issued-asset matching rejects same code from a different issuer", () => {
  const created = createBillSplit({
    mode: "equal",
    destination,
    asset: { code: "USDC", issuer },
    totalAmount: "20",
    names: ["Alice", "Bob"],
  });
  assert.ok(created.ok);

  const wrongIssuerPayment = payment("2001", "10.0000000", {
    asset: { type: "issued", code: "USDC", issuer: otherIssuer },
  });
  const progress = evaluateSplitProgress(created.split, [wrongIssuerPayment]);
  assert.equal(progress.shares[0].status, "unpaid");
  assert.equal(progress.shares[1].status, "unpaid");
});

test("splits survive serialization, handle damaged storage and can be deleted", () => {
  const created = createBillSplit({
    mode: "equal",
    title: "Trip",
    destination,
    totalAmount: "15",
    names: ["A", "B", "C"],
  }, { splitId: "split-trip-1", shareIds: ["share-trip-1", "share-trip-2", "share-trip-3"] });
  assert.ok(created.ok);

  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => { store.set(key, val); },
  };
  assert.equal(writeBillSplits(storage, addBillSplit([], created.split)), true);
  const loaded = readBillSplits(storage);
  assert.equal(loaded.damaged, false);
  assert.deepEqual(loaded.splits, [created.split]);

  const deleted = deleteBillSplit(loaded.splits, "split-trip-1");
  assert.deepEqual(deleted, []);
  assert.equal(parseBillSplits(serializeBillSplits(deleted)).splits.length, 0);

  assert.deepEqual(parseBillSplits("{broken"), { splits: [], damaged: true });
  assert.deepEqual(parseBillSplits(JSON.stringify({ version: 2, splits: [] })), { splits: [], damaged: true });
});
