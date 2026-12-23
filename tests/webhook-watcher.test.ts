import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createExampleReceiver } from "../packages/webhook-watcher/example-receiver";
import { signPayload, verifySignature } from "../packages/webhook-watcher/signing";
import { createSharedRateLimiter, loadAccounts } from "../packages/webhook-watcher/settings";
import { fileStore, type WatcherStore } from "../packages/webhook-watcher/store";
import {
  buildMessage,
  checkTargetUrl,
  createWatcherHealthServer,
  createWatcherHealthTracker,
  createWatcherRunner,
  deliverWithRetry,
  processAccounts,
  processOnce,
  resolveRuntimeHorizonUrl,
  RETRY_DELAYS_MS,
} from "../packages/webhook-watcher/watch";
import type { IncomingPayment, IncomingPaymentPage, IncomingPaymentsError } from "../src/lib/stellar/incoming-payments";
import { STELLAR_TESTNET_HORIZON_URL } from "../src/lib/stellar/network";

const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SENDER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const SECRET = "a-test-secret-of-sufficient-length";
const pay = (id: number, to = ACCOUNT): IncomingPayment => ({
  operationId: String(id),
  pagingToken: String(id),
  transactionHash: String(id).padStart(64, "c"),
  from: to === ACCOUNT ? SENDER : ACCOUNT,
  to,
  amount: "1.0000000",
  asset: { type: "native", code: "XLM" },
  createdAt: "2026-12-18T10:00:00Z",
});
const leftOut = { outgoing: 0, path_payment: 0, create_account: 0, failed: 0, other: 0, malformed: 0 };

/** Newest-first, two records per page, over a growing list of operation IDs. */
function horizon(ids: number[], account = ACCOUNT) {
  return async (cursor?: string) => {
    const newestFirst = [...ids].sort((a, b) => b - a).filter((id) => cursor === undefined || id < Number(cursor));
    const slice = newestFirst.slice(0, 2);
    const page: IncomingPaymentPage = {
      payments: slice.map((id) => pay(id, account)),
      leftOut,
      nextCursor: slice.length === 0 || newestFirst.length <= 2 ? null : String(slice[slice.length - 1]),
    };
    return { ok: true as const, value: page };
  };
}

class MemoryStore implements WatcherStore {
  readonly positions = new Map<string, string | null>();
  readonly failures = new Map<string, { account: string; payment: IncomingPayment; attempts: number; failedAt: string }>();
  failCheckpoint = false;

  constructor(initial: Record<string, string | null> = {}) {
    for (const [account, position] of Object.entries(initial)) this.positions.set(account, position);
  }
  async loadPosition(account: string) { return this.positions.get(account) ?? null; }
  async setPosition(account: string, operationId: string) { this.positions.set(account, operationId); }
  async markDelivered(account: string, operationId: string) {
    if (this.failCheckpoint) throw new Error("simulated state write failure");
    this.positions.set(account, operationId);
  }
  async recordFailedAndAdvance(account: string, payment: IncomingPayment, attempts: number) {
    this.failures.set(`${account}:${payment.operationId}`, { account, payment, attempts, failedAt: new Date().toISOString() });
    this.positions.set(account, payment.operationId);
  }
  async listFailed(account?: string) {
    return [...this.failures.values()].filter((item) => account === undefined || item.account === account);
  }
  async removeFailed(account: string, operationId: string) { this.failures.delete(`${account}:${operationId}`); }
}

async function temporaryDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), "feyo-webhook-watcher-"));
}

test("the first pass records its newest position without announcing old payments", async () => {
  const store = new MemoryStore();
  const sent: string[] = [];
  const outcome = await processOnce({
    account: ACCOUNT,
    read: horizon([1, 2, 3]),
    store,
    send: async (payment) => { sent.push(payment.operationId); return true; },
  });
  assert.deepEqual(outcome, { delivered: 0, failed: 0 });
  assert.equal(await store.loadPosition(ACCOUNT), "3");
  assert.deepEqual(sent, []);
});

test("failed delivery is durably queued and does not block later messages or restart", async () => {
  const directory = await temporaryDirectory();
  try {
    const store = fileStore(join(directory, "state.json"));
    await store.setPosition(ACCOUNT, "3");
    const sent: string[] = [];
    const outcome = await processOnce({
      account: ACCOUNT,
      read: horizon([4, 5]),
      store,
      send: async (payment) => { sent.push(payment.operationId); return payment.operationId !== "4"; },
    });
    assert.deepEqual(sent, ["4", "5"]);
    assert.deepEqual(outcome, { delivered: 1, failed: 1 });
    assert.equal(await store.loadPosition(ACCOUNT), "5");

    const restarted = fileStore(join(directory, "state.json"));
    const queued = await restarted.listFailed(ACCOUNT);
    assert.equal(queued.length, 1);
    assert.equal(queued[0].payment.operationId, "4");
    assert.equal(queued[0].attempts, RETRY_DELAYS_MS.length + 1);
    assert.equal((await restarted.loadPosition(ACCOUNT)), "5");
    const persisted = JSON.parse(await readFile(join(directory, "state.json"), "utf8"));
    assert.equal(persisted.accounts[ACCOUNT].position, "5");
    assert.equal(persisted.accounts[ACCOUNT].failed[0].payment.operationId, "4");
    assert.equal((await stat(join(directory, "state.json"))).mode & 0o777, 0o600);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a persisted failed message replays through the example receiver with its same ID and fresh signature", async () => {
  const directory = await temporaryDirectory();
  const received: Array<Record<string, unknown>> = [];
  const now = Math.floor(Date.now() / 1000);
  const server = createExampleReceiver(SECRET, (message) => received.push(message), () => now + 10);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const store = fileStore(join(directory, "state.json"));
    await store.setPosition(ACCOUNT, "8");
    await store.recordFailedAndAdvance(ACCOUNT, pay(9), RETRY_DELAYS_MS.length + 1);
    const queued = (await fileStore(join(directory, "state.json")).listFailed())[0];
    const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    const timestamps: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      timestamps.push(new Headers(init?.headers).get("X-Feyo-Timestamp") ?? "");
      return fetch(input, init);
    };
    const firstReplay = await deliverWithRetry(queued.payment, { url, secret: SECRET, nowSeconds: () => now, fetchImpl });
    const duplicateReplay = await deliverWithRetry(queued.payment, { url, secret: SECRET, nowSeconds: () => now + 1, fetchImpl });
    assert.equal(firstReplay, true);
    assert.equal(duplicateReplay, true);
    assert.deepEqual(timestamps, [String(now), String(now + 1)]);
    assert.equal(JSON.parse(buildMessage(queued.payment)).operationId, "9");
    assert.equal(received.length, 1);
    assert.equal(received[0].operationId, "9");
    await store.removeFailed(ACCOUNT, "9");
    assert.deepEqual(await fileStore(join(directory, "state.json")).listFailed(), []);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("an acknowledged webhook whose checkpoint fails is retried at-least-once with the same operation ID", async () => {
  const store = new MemoryStore({ [ACCOUNT]: "3" });
  const sent: string[] = [];
  store.failCheckpoint = true;
  await assert.rejects(processOnce({
    account: ACCOUNT,
    read: horizon([4]),
    store,
    send: async (payment) => { sent.push(payment.operationId); return true; },
  }), /simulated state write failure/);
  assert.equal(await store.loadPosition(ACCOUNT), "3");
  store.failCheckpoint = false;
  await processOnce({
    account: ACCOUNT,
    read: horizon([4]),
    store,
    send: async (payment) => { sent.push(payment.operationId); return true; },
  });
  assert.deepEqual(sent, ["4", "4"]);
  assert.equal(await store.loadPosition(ACCOUNT), "4");
});

test("catch-up never advances past a page limit before reaching the saved cursor", async () => {
  const store = new MemoryStore({ [ACCOUNT]: "7" });
  const sent: string[] = [];
  const outcome = await processOnce({
    account: ACCOUNT,
    read: horizon([8, 9, 10, 11, 12]),
    store,
    maxPages: 1,
    send: async (payment) => { sent.push(payment.operationId); return true; },
  });
  assert.match(outcome.error ?? "", /page limit/);
  assert.deepEqual(sent, []);
  assert.equal(await store.loadPosition(ACCOUNT), "7");
});

test("one account failure does not stop another account", async () => {
  const store = new MemoryStore({ [ACCOUNT]: "10", [SENDER]: "10" });
  const sent: string[] = [];
  const unavailable: { ok: false; error: IncomingPaymentsError } = {
    ok: false,
    error: { code: "unavailable", message: "first account offline" },
  };
  const outcomes = await processAccounts({
    accounts: [ACCOUNT, SENDER],
    read: async (account) => account === ACCOUNT
      ? unavailable
      : { ok: true, value: { payments: [pay(11, SENDER)], leftOut, nextCursor: null } },
    store,
    send: async (payment) => { sent.push(payment.operationId); return true; },
  });
  assert.equal(outcomes[0].outcome.error, "first account offline");
  assert.deepEqual(outcomes[1].outcome, { delivered: 1, failed: 0 });
  assert.deepEqual(sent, ["11"]);
  assert.equal(await store.loadPosition(SENDER), "11");
});

test("the shared limiter serializes reads and spaces all accounts globally", async () => {
  let now = 0;
  let active = 0;
  let maximumActive = 0;
  const starts: number[] = [];
  const limit = createSharedRateLimiter({
    minimumIntervalMs: 10,
    now: () => now,
    sleep: async (milliseconds) => { now += milliseconds; },
  });
  await Promise.all([1, 2, 3].map(() => limit(async () => {
    starts.push(now);
    active++;
    maximumActive = Math.max(maximumActive, active);
    await Promise.resolve();
    active--;
  })));
  assert.deepEqual(starts, [0, 10, 20]);
  assert.equal(maximumActive, 1);
});

test("legacy single-account state migrates without losing its saved position", async () => {
  const directory = await temporaryDirectory();
  try {
    const path = join(directory, "old-state.json");
    await writeFile(path, JSON.stringify({ lastOperationId: "12345" }), "utf8");
    const store = fileStore(path, ACCOUNT);
    assert.equal(await store.loadPosition(ACCOUNT), "12345");
    const saved = JSON.parse(await readFile(path, "utf8"));
    assert.equal(saved.version, 1);
    assert.equal(saved.accounts[ACCOUNT].position, "12345");
    assert.deepEqual(saved.accounts[ACCOUNT].failed, []);
    assert.equal(await fileStore(path).loadPosition(ACCOUNT), "12345");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("account settings validate multiple accounts and preserve legacy single-account configuration", async () => {
  const directory = await temporaryDirectory();
  try {
    const path = join(directory, "accounts.json");
    await writeFile(path, JSON.stringify({ accounts: [ACCOUNT, SENDER] }), "utf8");
    assert.deepEqual(await loadAccounts(path, undefined), [ACCOUNT, SENDER]);
    assert.deepEqual(await loadAccounts(undefined, ACCOUNT), [ACCOUNT]);
    await assert.rejects(loadAccounts(path, "GINVALID"), /include FEYO_ACCOUNT/);
    await writeFile(path, JSON.stringify({ accounts: [ACCOUNT, ACCOUNT] }), "utf8");
    await assert.rejects(loadAccounts(path, undefined), /duplicate account/);
    await writeFile(path, "{", "utf8");
    await assert.rejects(loadAccounts(path, undefined), /valid JSON/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("receiver retry uses a fresh timestamp, validates HMACs, and deduplicates operation IDs", async () => {
  const received: Array<Record<string, unknown>> = [];
  const now = Math.floor(Date.now() / 1000);
  const server = createExampleReceiver(SECRET, (message) => received.push(message), () => now + 10);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  const timestamps: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    timestamps.push(new Headers(init?.headers).get("X-Feyo-Timestamp") ?? "");
    return fetch(input, init);
  };
  try {
    assert.equal(await deliverWithRetry(pay(12), { url, secret: SECRET, fetchImpl, nowSeconds: () => now }), true);
    assert.equal(await deliverWithRetry(pay(12), { url, secret: SECRET, fetchImpl, nowSeconds: () => now + 1 }), true);
    assert.deepEqual(timestamps, [String(now), String(now + 1)]);
    assert.equal(received.length, 1);
    assert.equal(received[0].event, "incoming_payment_seen");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  const body = buildMessage(pay(9));
  assert.deepEqual(verifySignature({ secret: SECRET, timestamp: String(now), signature: `sha256=${signPayload(SECRET, now, body)}`, body, nowSeconds: now }), { ok: true });
  assert.deepEqual(verifySignature({ secret: SECRET, timestamp: String(now), signature: "sha256=zz", body, nowSeconds: now }), { ok: false, reason: "bad_signature" });
  assert.deepEqual(verifySignature({ secret: SECRET, timestamp: undefined, signature: undefined, body, nowSeconds: now }), { ok: false, reason: "bad_format" });
});

test("delivery retries with growing delays and a finite limit", async () => {
  const delays: number[] = [];
  let attempts = 0;
  const failed = await deliverWithRetry(pay(1), {
    url: new URL("https://shop.example/hook"),
    secret: SECRET,
    fetchImpl: async () => { attempts++; return new Response("no", { status: 500 }); },
    sleep: async (ms) => { delays.push(ms); },
  });
  assert.equal(failed, false);
  assert.equal(attempts, RETRY_DELAYS_MS.length + 1);
  assert.deepEqual(delays, RETRY_DELAYS_MS);
  let calls = 0;
  const recovered = await deliverWithRetry(pay(1), {
    url: new URL("https://shop.example/hook"),
    secret: SECRET,
    fetchImpl: async () => { calls++; if (calls < 3) throw new Error("offline"); return new Response("ok"); },
    sleep: async () => undefined,
  });
  assert.equal(recovered, true);
  assert.equal(calls, 3);
});

test("webhook URL permits HTTPS or local HTTP only and refuses URL credentials", () => {
  assert.ok(checkTargetUrl("https://shop.example/hook"));
  assert.ok(checkTargetUrl("http://localhost:3000/hook"));
  assert.ok(checkTargetUrl("http://127.0.0.1:3000/hook"));
  assert.equal(checkTargetUrl("http://shop.example/hook"), null);
  assert.equal(checkTargetUrl("https://user:pass@shop.example/hook"), null);
  assert.equal(checkTargetUrl("ftp://localhost/hook"), null);
  assert.equal(checkTargetUrl("nope"), null);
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
        accounts: [ACCOUNT],
        read: (_account, cursor) => horizon(ids)(cursor),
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
    assert.equal(await fileStore(statePath).loadPosition(ACCOUNT), "11");

    // Emit payment 12 while watcher is stopped, then restart a new runner on the same state file.
    ids.push(12);
    const health2 = createWatcherHealthTracker({ maxStaleMs: 60_000 });
    const runner2 = createWatcherRunner({
      deps: {
        accounts: [ACCOUNT],
        read: (_account, cursor) => horizon(ids)(cursor),
        store: fileStore(statePath),
        send: (payment) => deliverWithRetry(payment, { url: receiverUrl, secret: SECRET, sleep: async () => undefined }),
      },
      health: health2,
      pollIntervalMs: 60_000,
    });
    await runner2.runPass();
    await runner2.stop();

    assert.deepEqual(received.map((m) => m.operationId), ["11", "12"]);
    assert.equal(await fileStore(statePath).loadPosition(ACCOUNT), "12");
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

test("one unreadable account keeps the watcher unhealthy even when another account is read", async () => {
  const health = createWatcherHealthTracker({ maxStaleMs: 60_000 });
  let offline = true;
  const runner = createWatcherRunner({
    deps: {
      accounts: [ACCOUNT, SENDER],
      read: async (account, cursor) => account === ACCOUNT && offline
        ? { ok: false, error: { code: "unavailable", message: "first account offline" } }
        : horizon([1], account)(cursor),
      store: new MemoryStore(),
      send: async () => true,
    },
    health,
  });
  await runner.runPass();
  assert.equal(health.snapshot().healthy, false);
  assert.equal(health.snapshot().reason, "first account offline");
  offline = false;
  await runner.runPass();
  assert.equal(health.snapshot().healthy, true);
});
