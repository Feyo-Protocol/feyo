import { expect, test } from "@playwright/test";

test("workspace menu offers keyboard search without taking over form shortcuts", async ({ page, isMobile }) => {
  await page.goto("/app");
  await page.getByRole("button", { name: "Quick search" }).click();
  const dialog = page.getByRole("dialog");
  const query = dialog.getByLabel("Pages, saved recipients or public Testnet data");
  await query.fill("status");
  await expect(dialog.getByRole("link", { name: "Service status" })).toBeVisible();
  await query.fill("ab".repeat(32));
  await expect(dialog.getByRole("link", { name: /Look up transaction/ })).toHaveAttribute("href", /\/app\/inspect\?hash=/);
  await query.fill("S" + "A".repeat(55));
  await expect(query).toHaveValue("");
  await expect(dialog.getByRole("alert")).toContainText("cleared");
  await dialog.getByRole("button", { name: "Close search" }).click();
  await expect(page.getByRole("button", { name: "Quick search" })).toBeFocused();
  if (!isMobile) {
    await page.keyboard.press("Control+k");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

test("sidebar pages open in the same tab and ask before leaving an unsaved draft", async ({ page, isMobile }) => {
  await page.goto("/app");
  if (isMobile) await page.getByRole("button", { name: "Menu" }).click();
  const menu = page.getByRole("navigation", { name: "Workspace menu" });
  for (const name of ["Home", "Batch payouts", "Payment requests", "Receive", "Transaction inspector", "Receipt verification", "Service status", "Activity", "Assets", "Saved recipients"]) {
    await expect(menu.getByRole("link", { name, exact: true })).not.toHaveAttribute("target", /.+/);
  }
  await expect(menu.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  await page.evaluate(() => { document.documentElement.dataset.feyoUnsaved = "true"; });
  page.once("dialog", dialog => { expect(dialog.message()).toContain("not saved"); void dialog.dismiss(); });
  await menu.getByRole("link", { name: "Activity", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/?$/);
  await page.evaluate(() => { delete document.documentElement.dataset.feyoUnsaved; });
  if (isMobile && !(await menu.isVisible())) await page.getByRole("button", { name: "Menu" }).click();
  await menu.getByRole("link", { name: "Activity", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/activity$/);
});

test("explicit account lookup uses Testnet and reports incomplete reads", async ({ page }) => {
  const account = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
  const calls = [];
  await page.route("https://horizon-testnet.stellar.org/**", async route => {
    const path = new URL(route.request().url()).pathname;
    calls.push(path);
    if (path === "/ledgers") return route.fulfill({ json: { _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: 5000000 }] } } });
    await route.fulfill({ json: { account_id: account, subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "10.0000000", selling_liabilities: "0.0000000" }] } });
  });
  await page.goto("/app");
  await page.getByRole("button", { name: "Quick search" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Pages, saved recipients or public Testnet data").fill(account);
  expect(calls).toEqual([]);
  await dialog.getByRole("button", { name: "Look up on Testnet" }).click();
  await expect(dialog.getByRole("region", { name: "Testnet account lookup" })).toContainText("10");
  expect(calls).toEqual([`/accounts/${account}`, "/ledgers"]);
});

test("the development gallery is not available in a production build", async ({ page }) => {
  expect((await page.goto("/app/gallery")).status()).toBe(404);
});
