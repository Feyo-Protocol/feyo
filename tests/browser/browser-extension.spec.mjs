import { test, expect, chromium } from "@playwright/test";
import { resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

test("unpacked extension previews only the chosen Testnet request", async () => {
  const profile = await mkdtemp(resolve(tmpdir(), "feyo-extension-"));
  const extension = resolve("packages/browser-extension");
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    // Extensions need full Chromium; the default headless shell cannot load them.
    channel: "chromium",
    args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const id = new URL(worker.url()).host;
    const address = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
    const target = "https://feyo-silk.vercel.app/app/requests#v=1&network=testnet&asset=XLM&to=" + address + "&amount=1";
    await worker.evaluate(value => chrome.storage.session.set({ inspected: { text: value, source: "link", unsafe: false } }), target);
    const page = await context.newPage();
    await page.goto("chrome-extension://" + id + "/popup.html");
    await expect(page.locator("#result")).toContainText(address);
    await expect(page.locator("#result")).toContainText("not authenticated");
    const expiring = target.replace("v=1", "v=3") + "&expires=1700000000";
    await worker.evaluate(value => chrome.storage.session.set({ inspected: { text: value, source: "link", unsafe: false } }), expiring);
    await page.reload();
    await expect(page.locator("#result")).toContainText("Expires: 2023-11-14T22:13:20.000Z (expired)");
    await worker.evaluate(() => chrome.storage.session.set({ inspected: { text: "https://feyo-silk.vercel.app.evil.example/app/requests#v=1", source: "link", unsafe: false } }));
    await page.reload();
    await expect(page.locator("#status")).toContainText("does not point to the official");
    await worker.evaluate(() => chrome.storage.session.set({ inspected: { text: "GINVALID", source: "selection", unsafe: false } }));
    await page.reload();
    await expect(page.locator("#status")).toContainText("Invalid public Stellar");
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});
