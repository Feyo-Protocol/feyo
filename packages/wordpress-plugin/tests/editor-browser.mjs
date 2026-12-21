import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";

const origin = "http://127.0.0.1:8080";
const password = process.env.FEYO_WORDPRESS_TEST_ADMIN_PASSWORD;
assert.ok(password, "The isolated WordPress test password must be set.");
const directory = "test-results/wordpress-editor";
await mkdir(directory, { recursive: true });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
page.setDefaultTimeout(30_000);
let scriptRan = false;
page.on("dialog", async dialog => { scriptRan = true; await dialog.dismiss(); });
try {
  // This browser talks only to the isolated CI WordPress instance, never a ledger or wallet.
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === origin ? route.continue() : route.abort();
  });
  await page.goto(origin + "/wp-login.php");
  await page.locator("#user_login").fill("feyo-admin");
  await page.locator("#user_pass").fill(password);
  await page.locator("#wp-submit").click();
  await page.waitForURL(/\/wp-admin\//);
  await page.goto(origin + "/wp-admin/post-new.php?post_type=page");
  await page.waitForFunction(() => window.wp?.data?.select("core/block-editor") && window.wp.blocks?.getBlockType("feyo/testnet-request"));
  const close = page.getByRole("button", { name: "Close", exact: true });
  if (await close.count()) await close.first().click();
  const id = await page.evaluate(() => {
    const block = window.wp.blocks.createBlock("feyo/testnet-request", {
      recipient: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      amount: "3", asset: "XLM", issuer: "", label: "Coffee"
    });
    window.wp.data.dispatch("core/block-editor").resetBlocks([]);
    window.wp.data.dispatch("core/block-editor").insertBlocks(block);
    return block.clientId;
  });
  async function renderedBlock() {
    await expect.poll(async () => {
      for (const frame of page.frames()) if (await frame.locator('[data-type="feyo/testnet-request"]').count()) return true;
      return false;
    }).toBe(true);
    for (const frame of page.frames()) {
      const candidate = frame.locator('[data-type="feyo/testnet-request"]');
      if (await candidate.count()) return candidate.first();
    }
    throw Error("The WordPress editor did not mount the registered block.");
  }
  const block = await renderedBlock();
  await expect(block).toBeVisible();
  await expect(block).toContainText("Coffee");
  await expect(block).toContainText("Stellar Testnet, no real value.");
  await expect(block.locator("a")).toHaveAttribute("href", /\/app\/requests#v=1&network=testnet&asset=XLM&to=/);
  await page.screenshot({ path: directory + "/editor-valid.png", fullPage: true });

  const update = attributes => page.evaluate(({ id, attributes }) => {
    window.wp.data.dispatch("core/block-editor").updateBlockAttributes(id, attributes);
  }, { id, attributes });
  await update({ label: "<script>alert(1)</script>" });
  await expect(block).toContainText("<script>alert(1)</script>");
  assert.equal(await block.locator("script").count(), 0);
  assert.equal(scriptRan, false, "A label must not execute JavaScript.");
  await page.screenshot({ path: directory + "/editor-escaped-label.png", fullPage: true });

  await update({ label: "Invalid amount", amount: "1e3" });
  await expect(block.locator("a")).toHaveCount(0);
  await expect(block).toContainText("Stellar Testnet, no real value.");
  await page.screenshot({ path: directory + "/editor-invalid-input.png", fullPage: true });
  await update({ label: "Restored valid request", amount: "3" });
  await expect(block.locator("a")).toHaveAttribute("href", /amount=3(?:&|$)/);
  await update({ amount: "3", recipient: "not-a-public-address" });
  await expect(block.locator("a")).toHaveCount(0);
  await expect(block).toContainText("Stellar Testnet, no real value.");
  console.log("Real WordPress editor checks passed; valid, escaped-label and invalid-input screenshots captured.");
} finally {
  await context.close();
  await browser.close();
}
