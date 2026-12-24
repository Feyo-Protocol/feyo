import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { request } from "node:http";

test("French preference persists and keeps the workspace within mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("combobox", { name: "Language" }).selectOption("fr");
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(page.getByRole("heading", { name: "Envoyez et recevez des paiements sur Stellar. Puis vérifiez-les sur le registre." })).toBeVisible();
  await page.goto("/app");
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(page.getByRole("heading", { name: "Soldes Testnet" })).toBeVisible();
  await page.locator("#recipient").fill("invalid");
  await page.locator("#amount").fill("-1");
  await page.getByRole("button", { name: "Créer un brouillon local" }).click();
  await expect(page.locator("#recipient-error")).toContainText("adresse Stellar");
  await expect(page.locator("#amount-error")).toContainText("supérieur à zéro");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test("offline navigation shows no payment data", async ({ page, context, baseURL }) => {
  let offline = false;
  const proxy = createServer((req, res) => {
    if (offline) { req.socket.destroy(); return; }
    const upstream = request(new URL(req.url, baseURL), { method: req.method, headers: req.headers }, response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise(resolve => proxy.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + proxy.address().port;
  try {
  await page.goto(origin);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const keys = await page.evaluate(async () => {
    const cache = await caches.open("feyo-offline-v1");
    return (await cache.keys()).map(request => new URL(request.url).pathname).sort();
  });
  expect(keys).toEqual(["/pwa/icon-192.png", "/pwa/icon-512.png", "/pwa/offline.css", "/pwa/offline.html"]);
  offline = true;
  await page.goto(origin + "/app");
  await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
  await expect(page.getByText("No payment will be queued or sent by this page.")).toBeVisible();
  } finally { await context.close(); proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); }
});

test("mobile manifest exposes installable standalone metadata", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const manifest = await page.evaluate(async () => {
    const link = document.querySelector('link[rel="manifest"]');
    return (await fetch(link.href)).json();
  });
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/");
  for (const icon of manifest.icons) {
    const response = await page.request.get(icon.src);
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-type"]).toContain("image/png");
  }
});

test("waiting worker update does not reload or discard the current tab", async ({ page, baseURL }) => {
  let revision = 1;
  const proxy = createServer((req, res) => {
    const upstream = request(new URL(req.url, baseURL), { method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, response => {
      if (new URL(req.url, baseURL).pathname === "/sw.js") {
        const chunks = [];
        response.on("data", chunk => chunks.push(chunk));
        response.on("end", () => {
          res.writeHead(200, { "content-type": "application/javascript", "cache-control": "no-store" });
          res.end(Buffer.concat(chunks).toString() + "\n// revision " + revision);
        });
      } else { res.writeHead(response.statusCode, response.headers); response.pipe(res); }
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise(resolve => proxy.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + proxy.address().port;
  try {
    await page.goto(origin + "/app");
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await page.locator("#amount").fill("12.50");
    revision = 2;
    await page.evaluate(async () => { const registration = await navigator.serviceWorker.ready; await registration.update(); });
    await page.getByRole("button", { name: "Update safely" }).click();
    await expect(page.getByText("Finish any payment review or signing", { exact: false })).toBeVisible();
    await expect(page.locator("#amount")).toHaveValue("12.50");
    expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.ready).waiting))).toBe(true);
    const context = page.context();
    await page.close();
    const reopened = await context.newPage();
    try {
      await reopened.goto(origin + "/app");
      await expect.poll(() => reopened.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        return Boolean(registration.active && !registration.waiting && !registration.installing);
      })).toBe(true);
      await expect(reopened.getByRole("button", { name: "Update safely" })).toHaveCount(0);
    } finally { await reopened.close(); }
  } finally { if (!page.isClosed()) await page.close(); proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); }
});
