import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createExampleReceiver } from "../packages/webhook-watcher/example-receiver";
import { signPayload, verifySignature } from "../packages/webhook-watcher/signing";
import {
  buildMessage,
  checkTargetUrl,
  createWatcherHealthServer,
  createWatcherHealthTracker,
  createWatcherRunner,
  deliverWithRetry,
  fileStore,
  processOnce,
  resolveRuntimeHorizonUrl,
  RETRY_DELAYS_MS,
  type PositionStore,
} from "../packages/webhook-watcher/watch";
import type { IncomingPayment, IncomingPaymentPage } from "../src/lib/stellar/incoming-payments";
import { STELLAR_TESTNET_HORIZON_URL } from "../src/lib/stellar/network";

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

test("watcher health check fails when ledger has not been read, fails, or goes stale", async () => {
  let clock = 1_000_000;
  const tracker = createWatcherHealthTracker({ maxStaleMs: 60_000, now: () => clock });
  const server = createWatcherHealthServer(tracker);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    // Initially unhealthy before any successful ledger read.
    const initial = await fetch(`${base}/health`);
    assert.equal(initial.status, 503);
    assert.equal((await initial.json()).healthy, false);

    // Becomes healthy after a successful read.
    tracker.recordReadSuccess(clock);
    const ok = await fetch(`${base}/health`);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).status, "ok");

    // Stays healthy within maxStaleMs, then fails when stale.
    clock += 60_000;
    assert.equal((await fetch(`${base}/health`)).status, 200);
    clock += 1;
    const stale = await fetch(`${base}/health`);
    assert.equal(stale.status, 503);
    assert.match((await stale.json()).reason, /ago/);

    // Recovers on read success, then immediately fails when a read fails.
    tracker.recordReadSuccess(clock);
    assert.equal((await fetch(`${base}/health`)).status, 200);
    tracker.recordReadFailure("Horizon unavailable");
    const failed = await fetch(`${base}/health`);
    assert.equal(failed.status, 503);
    assert.equal((await failed.json()).reason, "Horizon unavailable");

    assert.equal((await fetch(`${base}/other`)).status, 404);
    assert.equal((await fetch(`${base}/health`, { method: "POST" })).status, 405);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("test Horizon override is allowed only in test mode and internal HTTP target hosts are opt-in", () => {
  assert.equal(resolveRuntimeHorizonUrl({}), STELLAR_TESTNET_HORIZON_URL);
  assert.throws(
    () => resolveRuntimeHorizonUrl({ FEYO_TEST_HORIZON_URL: "http://127.0.0.1:9999" }),
    /FEYO_TEST_MODE=1/,
  );
  assert.throws(
    () => resolveRuntimeHorizonUrl({ FEYO_TEST_MODE: "1", FEYO_TEST_HORIZON_URL: "https://evil.example" }),
    /localhost or a local test container/,
  );
  assert.equal(
    resolveRuntimeHorizonUrl({ FEYO_TEST_MODE: "1", FEYO_TEST_HORIZON_URL: "http://127.0.0.1:9999/" }),
    "http://127.0.0.1:9999",
  );
  assert.equal(
    resolveRuntimeHorizonUrl({ FEYO_TEST_MODE: "1", FEYO_TEST_HORIZON_URL: "http://fake-horizon:8000" }),
    "http://fake-horizon:8000",
  );

  assert.equal(checkTargetUrl("http://example-receiver:8789/hooks/feyo"), null);
  assert.ok(checkTargetUrl("http://example-receiver:8789/hooks/feyo", ["example-receiver"]));
  assert.equal(checkTargetUrl("http://shop.example/hook", ["shop.example"]), null);
});

test("clean runner shutdown finishes in-flight delivery and preserves position across restarts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "feyo-watcher-test-"));
  const statePath = join(dir, "state.json");
  const received: Array<Record<string, unknown>> = [];
  const receiver = createExampleReceiver(SECRET, (msg) => received.push(msg));
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const receiverUrl = new URL(`http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hooks/feyo`);

  try {
    const ids = [10];
    const health1 = createWatcherHealthTracker({ maxStaleMs: 60_000 });
    let releaseSend!: () => void;
    const sendStarted = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let unblockSend!: () => void;
    const sendGate = new Promise<void>((resolve) => {
      unblockSend = resolve;
    });

    const runner1 = createWatcherRunner({
      deps: {
        read: horizon(ids),
        store: fileStore(statePath),
        send: async (payment) => {
          releaseSend();
          await sendGate;
          return deliverWithRetry(payment, { url: receiverUrl, secret: SECRET, sleep: async () => undefined });
        },
      },
      health: health1,
      pollIntervalMs: 60_000,
    });

    // Baseline pass records 10 and skips announcing it.
    await runner1.runPass();
    assert.equal(health1.snapshot().healthy, true);
    assert.equal(received.length, 0);

    // Emit payment 11, start pass, trigger graceful stop mid-delivery, then unblock delivery.
    ids.push(11);
    const passPromise = runner1.runPass();
    await sendStarted;
    const stopPromise = runner1.stop();
    unblockSend();
    await Promise.all([passPromise, stopPromise]);

    assert.equal(received.length, 1);
    assert.equal(received[0].operationId, "11");
    assert.equal(await fileStore(statePath).load(), "11");

    // Emit payment 12 while watcher is stopped, then restart a new runner on the same state file.
    ids.push(12);
    const health2 = createWatcherHealthTracker({ maxStaleMs: 60_000 });
    const runner2 = createWatcherRunner({
      deps: {
        read: horizon(ids),
        store: fileStore(statePath),
        send: (payment) => deliverWithRetry(payment, { url: receiverUrl, secret: SECRET, sleep: async () => undefined }),
      },
      health: health2,
      pollIntervalMs: 60_000,
    });
    await runner2.runPass();
    await runner2.stop();

    assert.deepEqual(received.map((m) => m.operationId), ["11", "12"]);
    assert.equal(await fileStore(statePath).load(), "12");
  } finally {
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("Dockerfiles and docker-compose.yml enforce non-root user, state volume, healthchecks, and no baked secrets", async () => {
  const [verifyDf, watcherDf, compose] = await Promise.all([
    readFile("packages/verify-server/Dockerfile", "utf8"),
    readFile("packages/webhook-watcher/Dockerfile", "utf8"),
    readFile("docker-compose.yml", "utf8"),
  ]);
  assert.match(verifyDf, /^USER node$/m);
  assert.match(watcherDf, /^USER node$/m);
  assert.match(watcherDf, /^VOLUME \["\/data"\]$/m);
  assert.match(watcherDf, /^HEALTHCHECK /m);
  assert.match(compose, /watcher_state:\/data/);
  assert.match(compose, /FEYO_WEBHOOK_SECRET:\s*"\$\{FEYO_WEBHOOK_SECRET:\?/);
  assert.doesNotMatch(compose, /FEYO_TEST_MODE/);
});
