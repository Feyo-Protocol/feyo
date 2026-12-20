import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createExampleReceiver } from "../packages/webhook-watcher/example-receiver";
import { signPayload, verifySignature } from "../packages/webhook-watcher/signing";
import { buildMessage, checkTargetUrl, deliverWithRetry, processOnce, RETRY_DELAYS_MS, type PositionStore } from "../packages/webhook-watcher/watch";
import type { IncomingPayment, IncomingPaymentPage } from "../src/lib/stellar/incoming-payments";

// A fake Horizon page source, a local receiver and an in-memory position store.
const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SENDER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const SECRET = "a-test-secret-of-sufficient-length";
const pay = (id: number): IncomingPayment => ({ operationId: String(id), pagingToken: String(id), transactionHash: String(id).padStart(64, "c"), from: SENDER, to: ACCOUNT, amount: "1.0000000", asset: { type: "native", code: "XLM" }, createdAt: "2026-12-18T10:00:00Z" });
const leftOut = { outgoing: 0, path_payment: 0, create_account: 0, failed: 0, other: 0, malformed: 0 };

/** Pages of newest-first payments, two per page, over a growing list of ids. */
function horizon(ids: number[]) {
  return async (cursor?: string) => {
    const newestFirst = [...ids].sort((a, b) => b - a).filter((id) => cursor === undefined || id < Number(cursor));
    const slice = newestFirst.slice(0, 2);
    const page: IncomingPaymentPage = { payments: slice.map(pay), leftOut, nextCursor: slice.length === 0 || newestFirst.length <= 2 ? null : String(slice[slice.length - 1]) };
    return { ok: true as const, value: page };
  };
}
const memoryStore = (initial: string | null): PositionStore & { value: string | null } => {
  const store: PositionStore & { value: string | null } = { value: initial, load: async () => store.value, save: async (id: string) => { store.value = id; } };
  return store;
};

test("the first pass only records now, so old payments are not announced", async () => {
  const store = memoryStore(null);
  const sent: string[] = [];
  const outcome = await processOnce({ read: horizon([1, 2, 3]), store, send: async (p) => { sent.push(p.operationId); return true; } });
  assert.deepEqual(outcome, { delivered: 0 });
  assert.equal(store.value, "3");
  assert.deepEqual(sent, []);
});

test("restarting loses no payment and repeats none, even across pages", async () => {
  const ids = [1, 2, 3];
  const store = memoryStore(null);
  await processOnce({ read: horizon(ids), store, send: async () => true });
  ids.push(4, 5, 6, 7);
  const sent: string[] = [];
  const failing = await processOnce({ read: horizon(ids), store, send: async (p) => { if (p.operationId === "6") return false; sent.push(p.operationId); return true; } });
  assert.deepEqual(sent, ["4", "5"]);
  assert.equal(failing.delivered, 2);
  assert.ok(failing.error);
  assert.equal(store.value, "5");
  const restarted = await processOnce({ read: horizon(ids), store, send: async (p) => { sent.push(p.operationId); return true; } });
  assert.deepEqual(sent, ["4", "5", "6", "7"]);
  assert.equal(restarted.delivered, 2);
  assert.equal(store.value, "7");
});

test("a failing receiver is retried with growing delays and a limit", async () => {
  const delays: number[] = [];
  let attempts = 0;
  const gaveUp = await deliverWithRetry(pay(1), { url: new URL("https://shop.example/hook"), secret: SECRET, fetchImpl: async () => { attempts += 1; return new Response("no", { status: 500 }); }, sleep: async (ms) => { delays.push(ms); } });
  assert.equal(gaveUp, false);
  assert.equal(attempts, RETRY_DELAYS_MS.length + 1);
  assert.deepEqual(delays, RETRY_DELAYS_MS);
  let calls = 0;
  const recovered = await deliverWithRetry(pay(1), { url: new URL("https://shop.example/hook"), secret: SECRET, fetchImpl: async () => { calls += 1; if (calls < 3) throw new Error("down"); return new Response("ok"); }, sleep: async () => undefined });
  assert.equal(recovered, true);
  assert.equal(calls, 3);
});

test("plain HTTP is allowed only for localhost", () => {
  assert.ok(checkTargetUrl("https://shop.example/hook"));
  assert.ok(checkTargetUrl("http://localhost:3000/hook"));
  assert.ok(checkTargetUrl("http://127.0.0.1:3000/hook"));
  assert.equal(checkTargetUrl("http://shop.example/hook"), null);
  assert.equal(checkTargetUrl("ftp://localhost/hook"), null);
  assert.equal(checkTargetUrl("nope"), null);
});

test("the example receiver accepts a good message once and refuses a wrong signature or an old timestamp", async () => {
  const received: Array<Record<string, unknown>> = [];
  const now = 1_800_000_000;
  const server = createExampleReceiver(SECRET, (message) => received.push(message), () => now);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const body = buildMessage(pay(9));
  const post = (timestamp: number, signature: string) => fetch(url, { method: "POST", headers: { "X-Feyo-Timestamp": String(timestamp), "X-Feyo-Signature": signature }, body }).then((r) => r.status);
  try {
    const good = `sha256=${signPayload(SECRET, now, body)}`;
    assert.equal(await post(now, good), 200);
    assert.equal(await post(now, good), 200);
    assert.equal(received.length, 1);
    assert.equal(received[0].event, "incoming_payment_seen");
    assert.equal(await post(now, `sha256=${signPayload("wrong-secret-wrong-secret", now, body)}`), 401);
    assert.equal(await post(now - 3_600, `sha256=${signPayload(SECRET, now - 3_600, body)}`), 401);
    assert.equal(received.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.deepEqual(verifySignature({ secret: SECRET, timestamp: String(now), signature: "sha256=zz", body, nowSeconds: now }), { ok: false, reason: "bad_signature" });
  assert.deepEqual(verifySignature({ secret: SECRET, timestamp: undefined, signature: undefined, body, nowSeconds: now }), { ok: false, reason: "bad_format" });
});
