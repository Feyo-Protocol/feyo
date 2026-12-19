import assert from "node:assert/strict";
import { test } from "node:test";
import { createFreighterRequestStarter } from "../src/wallet/freighter-requests";

test("overlapping wallet reads start in distinct timestamp ranges and preserve response types", async () => {
  let clock = 1000; const stamps: number[] = [];
  const start = createFreighterRequestStarter({ now: () => clock, elapsed: () => clock, wait: async ms => { clock += ms; } });
  let release!: (value: string) => void;
  const signature = start(() => { stamps.push(clock); return new Promise<string>(resolve => { release = resolve; }); });
  const [account, network] = await Promise.all([
    start(async () => { stamps.push(clock); return { address: "fixture account" }; }),
    start(async () => { stamps.push(clock); return { network: "TESTNET" }; }),
  ]);
  assert.deepEqual(account, { address: "fixture account" }); assert.deepEqual(network, { network: "TESTNET" });
  assert.deepEqual(stamps, [1000, 1002, 1004]);
  release("fixture authorization"); assert.equal(await signature, "fixture authorization");
});
test("failed requests do not stall later wallet reads; stalled/backward clocks fail closed", async () => {
  let clock = 1000;
  const start = createFreighterRequestStarter({ now: () => clock, elapsed: () => clock, wait: async ms => { clock += ms; } });
  await assert.rejects(start(async () => { throw Error("fixture wallet error"); }));
  assert.equal(await start(async () => "next response"), "next response");
  clock = 999; let called = false;
  await assert.rejects(start(async () => { called = true; return true; }), /clock changed/); assert.equal(called, false);
  let elapsed = 0;
  const stalled = createFreighterRequestStarter({ now: () => 1000, elapsed: () => elapsed, wait: async ms => { elapsed += ms; } });
  await stalled(async () => true);
  await assert.rejects(stalled(async () => { called = true; return true; }), /clock unavailable/); assert.equal(called, false);
});

test("the installed Freighter bridge keeps concurrent account/network replies distinct", async t => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window"), originalNow = Date.now, originalRandom = Math.random;
  let clock = 1_800_000_000_000;
  const address = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const requests: Array<{ messageId: number; type: string }> = [];
  const bridge = Object.assign(new EventTarget(), {
    freighter: true, location: { origin: "http://fixture.local" },
    postMessage(data: Record<string, unknown>) {
      queueMicrotask(() => { const event = new Event("message"); Object.defineProperties(event, { source: { value: bridge }, data: { value: data } }); bridge.dispatchEvent(event); });
    },
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: bridge });
  Date.now = () => clock; Math.random = () => 0.5;
  t.after(() => { Date.now = originalNow; Math.random = originalRandom; if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window"); });
  bridge.addEventListener("message", event => {
    const data = (event as unknown as { data: { source: string; messageId: number; type: string } }).data;
    if (data?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
    requests.push(data);
    const result = data.type === "REQUEST_NETWORK_DETAILS" ? { networkDetails: { network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" } } : { publicKey: address };
    bridge.postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: data.messageId, ...result });
  });
  const imported = await import("@stellar/freighter-api");
  const api = typeof imported.getAddress === "function" ? imported : imported.default;
  // Deterministically reproduce the pinned SDK's collision before applying the guard.
  const baseline = await Promise.allSettled([api.getAddress(), api.getNetworkDetails()]);
  assert.equal(new Set(requests.map(r => r.messageId)).size, 1);
  assert.ok(baseline.some(result => result.status === "rejected"));
  requests.length = 0;
  const start = createFreighterRequestStarter({ now: () => clock, elapsed: () => clock, wait: async ms => { clock += ms; } });
  const [account, network] = await Promise.all([start(() => api.getAddress()), start(() => api.getNetworkDetails())]);
  assert.equal(account.address, address); assert.equal(network.network, "TESTNET");
  assert.equal(new Set(requests.map(r => r.messageId)).size, requests.length);
});
