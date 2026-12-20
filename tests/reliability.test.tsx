import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import { PanelBoundary } from "../src/components/reliability/PanelBoundary";
import { SavedAttemptMessage } from "../src/components/reliability/SavedAttemptWarning";
import { ServiceStatusList } from "../src/components/reliability/ServiceStatusPanel";
import { consoleRedactionScript, HIDDEN_ERROR_MESSAGE } from "../src/lib/reliability/console-redaction";
import { savedAttemptState } from "../src/lib/reliability/saved-attempt";
import { pollWhileVisible } from "../src/lib/reliability/status-polling";
import { testnetAttemptStorageKeys } from "../src/lib/stellar/attempt-keys";
import { compareWithHorizon, readHorizonStatus, readRpcStatus, type ServiceStatus } from "../src/lib/stellar/network-status";

const ADDRESS = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const storage = (entries: Record<string, string>) => ({
  length: Object.keys(entries).length,
  key: (index: number) => Object.keys(entries)[index] ?? null,
  getItem: (key: string) => entries[key] ?? null,
});

test("every kind of saved attempt is found, even a damaged one", () => {
  for (const key of testnetAttemptStorageKeys(ADDRESS)) assert.equal(savedAttemptState(storage({ other: "x", [key]: "damaged" })), "present", key);
  assert.equal(savedAttemptState(storage({ "feyo.testnet.contacts.v1": "{}", "feyo.theme.v1": "dark" })), "absent");
});

test("storage that cannot be read still warns, and no attempt shows nothing", () => {
  const blocked = { length: 1, key: () => { throw new Error("blocked"); }, getItem: () => null };
  assert.equal(savedAttemptState(blocked), "unreadable");
  assert.equal(savedAttemptState(null), "unreadable");
  assert.match(renderToStaticMarkup(<SavedAttemptMessage state="unreadable" />), /Do not pay again yet/);
  assert.match(renderToStaticMarkup(<SavedAttemptMessage state="present" />), /Do not pay again yet/);
  assert.equal(renderToStaticMarkup(<SavedAttemptMessage state="absent" />), "");
});

test("a panel boundary keeps no error details", () => {
  assert.deepEqual(PanelBoundary.getDerivedStateFromError(), { failed: true });
  assert.equal(renderToStaticMarkup(<PanelBoundary title="Panel"><p>content</p></PanelBoundary>), "<p>content</p>");
});

test("the console guard hides errors, addresses, XDR and stacks but keeps plain messages", () => {
  const written: unknown[][] = [];
  const sandbox = { console: { error: (...args: unknown[]) => { written.push(args); } } };
  runInNewContext(consoleRedactionScript(), sandbox);
  sandbox.console.error(new Error(`failed for ${ADDRESS}`));
  sandbox.console.error(`bad account ${ADDRESS}`);
  sandbox.console.error("envelope " + "AAAA".repeat(30));
  sandbox.console.error("Error: x\n    at render (chunk.js:1:2)");
  sandbox.console.error("%s", { address: ADDRESS });
  sandbox.console.error("A plain message");
  assert.deepEqual(written, [...Array.from({ length: 5 }, () => [HIDDEN_ERROR_MESSAGE]), ["A plain message"]]);
});

test("one service up and the other down are shown separately", () => {
  const services: ServiceStatus[] = [
    { service: "Horizon", state: "working", label: "Horizon: working", latestLedger: 1000, ledgerAgeSeconds: 4, typicalFeeStroops: "100" },
    { service: "Stellar RPC", state: "unavailable", label: "Stellar RPC: unavailable" },
  ];
  const [horizon, rpc] = renderToStaticMarkup(<ServiceStatusList services={services} />).split('data-testid="status-rpc"');
  assert.match(horizon, /Working/);
  assert.match(horizon, /1000/);
  assert.match(horizon, /100 stroops/);
  assert.doesNotMatch(horizon, /Unavailable/);
  assert.match(rpc, /Unavailable/);
  assert.doesNotMatch(rpc, /Working/);
});

test("a late answer and an RPC behind Horizon are slow", async () => {
  let clock = 1_000_000;
  const late = async () => { clock += 5_000; return new Response(JSON.stringify({ result: { status: "healthy", latestLedger: 90 } })); };
  assert.equal((await readRpcStatus({ fetchImpl: late, now: () => clock })).state, "slow");
  const closedAt = new Date(clock).toISOString();
  const lateHorizon = async () => { clock += 5_000; return new Response(JSON.stringify({ _embedded: { records: [{ sequence: 100, closed_at: closedAt }] } })); };
  assert.equal((await readHorizonStatus({ fetchImpl: lateHorizon, now: () => clock })).state, "slow");

  const horizon: ServiceStatus = { service: "Horizon", state: "working", label: "Horizon: working", latestLedger: 100 };
  const rpc = (latestLedger: number): ServiceStatus => ({ service: "Stellar RPC", state: "working", label: "Stellar RPC: working", latestLedger });
  assert.equal(compareWithHorizon(rpc(94), horizon).state, "working");
  assert.equal(compareWithHorizon(rpc(93), horizon).state, "slow");
  assert.match(compareWithHorizon(rpc(93), horizon).label, /slow/);
  assert.equal(compareWithHorizon(rpc(1), { ...horizon, state: "unavailable" }).state, "working");
});

test("polling stops while the page is hidden, resumes when shown and ends on cleanup", async () => {
  let visibility: DocumentVisibilityState = "visible";
  let changed: () => void = () => undefined;
  let removed = false;
  const page = {
    get visibilityState() { return visibility; },
    addEventListener: (_type: string, listener: () => void) => { changed = listener; },
    removeEventListener: () => { removed = true; },
  } as unknown as Document;
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  let reads = 0;
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const stop = pollWhileVisible(async () => { reads += 1; if (reads === 2) throw new Error("offline"); }, {
    page,
    setTimer: (run) => { timers.set(++nextTimer, run); return nextTimer; },
    clearTimer: (timer) => { timers.delete(timer as number); },
  });
  const fire = () => { const [id, run] = [...timers][0]; timers.delete(id); run(); };
  await settle();
  assert.deepEqual([reads, timers.size], [1, 1]);
  fire(); await settle();
  assert.deepEqual([reads, timers.size], [2, 1], "a failed read keeps refreshing");
  visibility = "hidden"; changed(); await settle();
  assert.deepEqual([reads, timers.size], [2, 0]);
  visibility = "visible"; changed(); await settle();
  assert.deepEqual([reads, timers.size], [3, 1]);
  stop();
  assert.deepEqual([timers.size, removed], [0, true]);
});
