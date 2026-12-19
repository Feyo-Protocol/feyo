import { installConsumer } from "../../test-utils/install-consumer.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageDir, "../..");
const npmCli = process.env.npm_execpath;
const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const HASH = "ab".repeat(32);
let work;
let consumer;
let kit;

before(() => {
  work = mkdtempSync(join(tmpdir(), "feyo-checkout-"));
  assert.ok(!work.startsWith(repoRoot), "package must be installed outside the repository");
  assert.ok(npmCli, "run this package test through npm so npm_execpath is available");
  const [packed] = JSON.parse(execFileSync(process.execPath, [npmCli, "pack", "--json", "--pack-destination", work], { cwd: packageDir, encoding: "utf8" }));
  const tarball = join(work, packed.filename);
  consumer = join(work, "consumer");
  installConsumer({ repoRoot, dir: consumer, tarball, packageDir, npmCli });
  kit = createRequire(join(consumer, "index.js"))("@feyo/testnet-checkout-kit");
});

after(() => { if (work) rmSync(work, { recursive: true, force: true }); });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function payment(id, overrides = {}) {
  return {
    id: String(id), paging_token: String(id), transaction_hash: HASH,
    transaction_successful: true, type: "payment", from: SOURCE,
    to: DESTINATION, amount: "2.5000000", asset_type: "native", created_at: new Date().toISOString(), ...overrides,
  };
}

const requestResult = () => kit.createCheckoutLink("https://shop.example/checkout?cart=1", DESTINATION, "2.5", "XLM");

test("packed package installs out of tree, exports declarations and creates canonical request links", () => {
  const result = requestResult();
  assert.equal(result.ok, true);
  assert.match(result.url, /^https:\/\/shop\.example\/checkout\?cart=1#v=1&network=testnet&asset=XLM&to=/);
  assert.equal(result.request.amount, "2.5");
  assert.ok(readFileSync(join(consumer, "node_modules/@feyo/testnet-checkout-kit/dist/packages/checkout/index.d.ts"), "utf8").includes("watchForPossiblePayments"));
  assert.equal(kit.createCheckoutLink("javascript:alert(1)", DESTINATION, "1").ok, false);
});

test("reports each equal payment as a separate possible match and never calls it paid", async () => {
  const result = requestResult();
  const found = [];
  const statuses = [];
  let calls = 0;
  const watch = kit.watchForPossiblePayments(result.request, {
    since: new Date(Date.now() - 10_000), maxDurationMs: 15_000, pollIntervalMs: 1_000,
    fetchImpl: async () => {
      calls += 1;
      return json({ _embedded: { records: [payment(101), payment(102), payment(101)] } });
    },
    onPossibleMatch: (row) => found.push(row.operationId),
    onStatus: (status) => statuses.push(status),
  });
  for (let attempt = 0; attempt < 30 && found.length < 2; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  watch.stop();
  assert.equal(await watch.done, "stopped");
  assert.deepEqual(found, ["101", "102"]);
  assert.ok(calls >= 1);
  assert.ok(statuses.includes("possible_match_found"));
  assert.ok(!statuses.includes("paid"));
});

test("filters old, wrong-destination, wrong-amount and wrong-asset rows", async () => {
  const result = requestResult();
  const found = [];
  const watch = kit.watchForPossiblePayments(result.request, {
    since: new Date(Date.now() - 10_000), maxDurationMs: 10_000, pollIntervalMs: 1_000,
    fetchImpl: async () => json({ _embedded: { records: [
      payment(1, { created_at: "2020-01-01T00:00:00.000Z" }),
      payment(2, { to: SOURCE }), payment(3, { amount: "2.4" }),
      payment(4, { asset_type: "credit_alphanum4", asset_code: "USD", asset_issuer: SOURCE }),
    ] } }),
    onPossibleMatch: (row) => found.push(row.operationId),
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  watch.stop();
  await watch.done;
  assert.deepEqual(found, []);
});

test("stop and fixed expiry both settle the watcher", async () => {
  const result = requestResult();
  const stopped = kit.watchForPossiblePayments(result.request, {
    maxDurationMs: 15_000, pollIntervalMs: 5_000,
    fetchImpl: async () => json({ _embedded: { records: [] } }),
  });
  stopped.stop();
  assert.equal(await stopped.done, "stopped");

  const statuses = [];
  const expired = kit.watchForPossiblePayments(result.request, {
    maxDurationMs: 1_000, pollIntervalMs: 1_000,
    fetchImpl: async () => json({ _embedded: { records: [] } }),
    onStatus: (status) => statuses.push(status),
  });
  assert.equal(await expired.done, "expired");
  assert.ok(statuses.includes("expired"));
});

test("backs off after HTTP 429 and can be stopped while waiting", async () => {
  const result = requestResult();
  let calls = 0;
  const watch = kit.watchForPossiblePayments(result.request, {
    maxDurationMs: 15_000, pollIntervalMs: 1_000,
    fetchImpl: async () => { calls += 1; return json({}, 429); },
  });
  for (let attempt = 0; attempt < 30 && calls === 0; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  watch.stop();
  assert.equal(await watch.done, "stopped");
  assert.equal(calls, 1);
});

test("fixed deadline settles even if fetch or its body ignores cancellation", async () => {
  for (const fetchImpl of [
    async () => new Promise(() => {}),
    async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }),
  ]) {
    const statuses = [], started = Date.now();
    const watch = kit.watchForPossiblePayments(requestResult().request, {
      maxDurationMs: 1000, pollIntervalMs: 1000, fetchImpl,
      onStatus: status => statuses.push(status),
    });
    assert.equal(await watch.done, "expired");
    assert.ok(Date.now() - started < 2500);
    assert.deepEqual(statuses, ["waiting", "expired"]);
  }
});

test("leaving the page stops the watcher and clears its deadline", async () => {
  const page = new EventTarget();
  globalThis.window = page;
  try {
    const statuses = [];
    const watch = kit.watchForPossiblePayments(requestResult().request, {
      maxDurationMs: 1000, fetchImpl: async () => new Promise(() => {}), onStatus: s => statuses.push(s),
    });
    page.dispatchEvent(new Event("pagehide"));
    assert.equal(await watch.done, "stopped");
    assert.deepEqual(statuses, ["waiting"]);
  } finally { delete globalThis.window; }
});

test("429 backoff delays a second read and the validated request survives caller mutation", async () => {
  const result = requestResult();
  const calls = [], matches = [];
  const mutableRequest = { ...result.request };
  const watch = kit.watchForPossiblePayments(mutableRequest, {
    maxDurationMs: 10_000, pollIntervalMs: 1000, since: new Date(Date.now() - 10_000),
    fetchImpl: async () => { calls.push(Date.now()); return calls.length === 1 ? json({}, 429) : json({ _embedded: { records: [payment(201)] } }); },
    onPossibleMatch: p => matches.push(p.operationId),
  });
  mutableRequest.destination = SOURCE;
  for (let i = 0; i < 60 && matches.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 50));
  watch.stop(); await watch.done;
  assert.deepEqual(matches, ["201"]);
  assert.ok(calls[1] - calls[0] >= 1900);
});

test("a TypeScript consumer resolves the installed public checkout entry and types out of tree", () => {
  writeFileSync(join(consumer, "index.ts"), `
import { createCheckoutLink, watchForPossiblePayments, type CheckoutWatchHandle } from '@feyo/testnet-checkout-kit';
const link = createCheckoutLink('https://shop.example', '${DESTINATION}', '2.5');
if (link.ok) { const handle: CheckoutWatchHandle = watchForPossiblePayments(link.request); handle.stop(); }
`);
  execFileSync(process.execPath, [join(repoRoot, "node_modules/typescript/bin/tsc"), "--noEmit", "--strict", "--skipLibCheck", "--target", "ES2020", "--module", "Node16", "--moduleResolution", "Node16", "index.ts"], { cwd: consumer, stdio: "pipe" });
});
