import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function worker() {
  const listeners = new Map();
  const stored = new Map();
  const offline = new Response("offline");
  const cache = {
    async addAll(requests) { for (const request of requests) stored.set(new URL(request.url).pathname, offline); },
    async match(path) { return stored.get(path); },
  };
  const origin = "https://feyo.example";
  const context = {
    self: { location: { origin }, addEventListener: (name, fn) => listeners.set(name, fn) },
    caches: { open: async () => cache, keys: async () => [], delete: async () => true },
    Request: class extends Request { constructor(path, options) { super(new URL(path, origin), options); } },
    Response, URL, fetch: async () => { throw new Error("offline"); },
  };
  vm.runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), context);
  return { listeners, stored, origin };
}
test("worker stores only explicitly approved offline assets", async () => {
  const {listeners, stored} = worker();
  let install;
  listeners.get("install")({waitUntil: value => { install = value; }});
  await install;
  assert.deepEqual([...stored.keys()].sort(), ["/pwa/icon-192.png","/pwa/icon-512.png","/pwa/offline.css","/pwa/offline.html"]);
});
test("worker ignores ledger reads, same-origin APIs and payment POSTs", () => {
  const {listeners, origin} = worker();
  for (const [url, method] of [["https://horizon-testnet.stellar.org/accounts/GEXAMPLE","GET"],[origin+"/api/balances","GET"],[origin+"/app","POST"],[origin+"/pwa/offline.css?private=1","GET"]]) {
    listeners.get("fetch")({request:{url,method,mode:"cors"},respondWith:()=>assert.fail("unexpected interception")});
  }
});
test("offline navigation returns only the offline document", async () => {
  const {listeners, origin} = worker();
  let pending;
  listeners.get("install")({waitUntil: value => {pending=value;}});
  await pending;
  listeners.get("fetch")({request:{url:origin+"/app",method:"GET",mode:"navigate"},respondWith:value=>{pending=value;}});
  assert.equal(await (await pending).text(),"offline");
});
test("worker never intercepts or caches shared content on /app/share", async () => {
  const {listeners, stored, origin} = worker();
  let install;
  listeners.get("install")({waitUntil: value => { install = value; }});
  await install;
  for (const mode of ["navigate", "cors", "same-origin"]) {
    listeners.get("fetch")({
      request: {
        url: origin + "/app/share?title=Feyo&text=GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
        method: "GET",
        mode,
      },
      respondWith: () => assert.fail("unexpected interception of shared content"),
    });
  }
  assert.deepEqual([...stored.keys()].sort(), ["/pwa/icon-192.png","/pwa/icon-512.png","/pwa/offline.css","/pwa/offline.html"]);
});
