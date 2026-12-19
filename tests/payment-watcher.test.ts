import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncomingPayment, IncomingPaymentPage, IncomingPaymentsError } from "../src/lib/stellar/incoming-payments";
import { createPaymentWatcher } from "../src/lib/stellar/payment-watcher";
import type { Result } from "../src/lib/result";

// Fixtures only: no live network and a controlled clock.
const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SENDER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";

const pay = (id: number): IncomingPayment => ({
  operationId: String(id), pagingToken: String(id), transactionHash: String(id).padStart(64, "a"),
  from: SENDER, to: ACCOUNT, amount: "1.0000000", asset: { type: "native", code: "XLM" }, createdAt: "2026-12-18T10:00:00Z",
});
const leftOut = { outgoing: 0, path_payment: 0, create_account: 0, failed: 0, other: 0, malformed: 0 };
const page = (ids: number[], nextCursor: string | null = null): Result<IncomingPaymentPage, IncomingPaymentsError> =>
  ({ ok: true, value: { payments: ids.map(pay), leftOut, nextCursor } });
const failure = (code: IncomingPaymentsError["code"]): Result<IncomingPaymentPage, IncomingPaymentsError> =>
  ({ ok: false, error: { code, message: code } });

/** A clock the test moves by hand: scheduled callbacks run only when told to. */
function harness(replies: Array<Result<IncomingPaymentPage, IncomingPaymentsError>>, extra: { intervalMs?: number; maxIntervalMs?: number } = {}) {
  const delays: number[] = [];
  let pending: (() => void) | undefined;
  const announced: string[][] = [];
  const calls: Array<string | undefined> = [];
  const watcher = createPaymentWatcher({
    read: async (cursor) => { calls.push(cursor); return replies.shift() ?? failure("unavailable"); },
    onNewPayments: (payments) => announced.push(payments.map((p) => p.operationId)),
    schedule: (callback, delayMs) => { delays.push(delayMs); pending = callback; return callback; },
    cancel: () => { pending = undefined; },
    ...extra,
  });
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const tick = async () => { const run = pending; pending = undefined; run?.(); await settle(); };
  return { watcher, delays, announced, calls, tick, settle, hasPending: () => pending !== undefined };
}

test("payments that existed before watching are not announced, new ones are announced once, oldest first", async () => {
  const h = harness([page([5, 4]), page([7, 6, 5, 4]), page([7, 6, 5, 4])]);
  h.watcher.start();
  await h.settle();
  assert.deepEqual(h.announced, []);
  await h.tick();
  assert.deepEqual(h.announced, [["6", "7"]]);
  await h.tick();
  assert.deepEqual(h.announced, [["6", "7"]]);
});

test("after an outage nothing is missed or repeated, even across several pages", async () => {
  const h = harness([page([3]), failure("unavailable"), page([9, 8], "8"), page([7, 6, 3], "3")]);
  h.watcher.start();
  await h.settle();
  await h.tick(); // outage
  assert.deepEqual(h.announced, []);
  await h.tick(); // recovery reads older pages until it meets a known payment
  assert.deepEqual(h.announced, [["6", "7", "8", "9"]]);
  assert.deepEqual(h.calls, [undefined, undefined, undefined, "8"]);
});

test("errors wait longer, rate limiting waits longest, and a good read resets the wait", async () => {
  const h = harness([page([1]), failure("unavailable"), failure("rate_limited"), page([1])], { intervalMs: 1_000, maxIntervalMs: 60_000 });
  h.watcher.start();
  await h.settle();
  await h.tick();
  await h.tick();
  await h.tick();
  assert.deepEqual(h.delays, [1_000, 2_000, 8_000, 1_000]);
});

test("stopping ignores a late answer and schedules nothing more", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const states: string[] = [];
  let scheduled = 0;
  const watcher = createPaymentWatcher({
    read: async () => { await gate; return page([1]); },
    onNewPayments: () => assert.fail("must not announce after stop"),
    onStateChange: (state) => states.push(state),
    schedule: () => { scheduled += 1; return 0; },
    cancel: () => undefined,
  });
  watcher.start();
  watcher.stop();
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(states, ["slow", "stopped"]);
  assert.equal(scheduled, 0);
  assert.equal(watcher.state, "stopped");
});
