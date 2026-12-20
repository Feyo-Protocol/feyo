/* Offline fallback only: no ledger, HTML shell, API, or transaction caching. */
const CACHE = "feyo-offline-v1";
const OFFLINE = "/pwa/offline.html";
const STATIC = [OFFLINE, "/pwa/offline.css", "/pwa/icon-192.png", "/pwa/icon-512.png"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(STATIC.map(path => new Request(path, { cache: "reload", credentials: "omit" })))));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("feyo-offline-") && key !== CACHE).map(key => caches.delete(key)))));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => (await caches.open(CACHE)).match(OFFLINE).then(response => response || Response.error())));
  } else if (!url.search && STATIC.includes(url.pathname)) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(url.pathname)).then(response => response || fetch(request)));
  }
});
