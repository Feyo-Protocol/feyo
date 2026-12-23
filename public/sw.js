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
  if (url.pathname === "/app/share" || url.pathname.startsWith("/app/share/")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => {
      const cached = await (await caches.open(CACHE)).match(OFFLINE);
      if (!cached) return Response.error();
      return new Response(await cached.text(), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" } });
    }));
  } else if (!url.search && STATIC.includes(url.pathname)) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(url.pathname)).then(response => response || fetch(request)));
  }
});
