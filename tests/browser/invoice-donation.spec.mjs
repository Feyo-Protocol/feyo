import { expect, test } from "@playwright/test";

const account = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
test("invoice creates a fragment-only link, opens, and exposes printing", async ({ page }) => {
  await page.goto("/app/invoice");
  await page.getByLabel("Seller", { exact: true }).fill("Studio");
  await page.getByLabel("Customer", { exact: true }).fill("Client");
  await page.getByLabel("Invoice number").fill("INV-1");
  await page.getByLabel("Due date").fill("2027-01-15");
  await page.getByLabel("Recipient Stellar address").fill(account);
  await page.getByLabel("Description").fill("Design");
  await page.getByLabel("Quantity").fill("0.5");
  await page.getByLabel("Unit price (XLM)").fill("0.0000001");
  await page.getByRole("button", { name: "Create invoice link" }).click();
  const link = await page.getByLabel("Invoice link").inputValue();
  expect(link).toContain("#invoice=");
  await page.goto(link);
  await expect(page.getByText("Total: 0.0000001 XLM")).toBeVisible();
  await expect(page.getByRole("button", { name: "Print invoice" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Review payment" })).toHaveAttribute("href", /\/app\/requests#/);
});
test("donation page opens a chosen amount and distinguishes unavailable progress", async ({ page }) => {
  await page.goto("/app/donate");
  await page.getByLabel("Title").fill("Community");
  await page.getByLabel("Recipient G-address").fill(account);
  await page.getByLabel("Start date (UTC)").fill("2026-12-01");
  await page.getByLabel("Optional goal").fill("100");
  await page.getByLabel("Up to four suggested amounts, comma separated").fill("1,2");
  await page.getByRole("button", { name: "Create donation link" }).click();
  const link = await page.getByLabel("Donation link").inputValue();
  await page.route("https://horizon-testnet.stellar.org/**", route => route.fulfill({ status: 503, body: "offline" }));
  await page.goto(link);
  await expect(page.locator("main").getByRole("alert")).toContainText("Could not load");
  await expect(page.getByText(/Payments since.*Not loaded/)).toBeVisible();
  await page.getByRole("button", { name: "2", exact: true }).click();
  await page.getByRole("button", { name: "Review payment" }).click();
  await expect(page).toHaveURL(/\/app\/requests#/);
});
