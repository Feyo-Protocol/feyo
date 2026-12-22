import { expect, test } from "@playwright/test";

const first = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const second = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";

test("add, rename, reload and remove view-only accounts with separate failures", async ({ page }) => {
  await page.route("https://horizon-testnet.stellar.org/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ledgers") return route.fulfill({ json: { _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: "5000000" }] } } });
    const address = path.split("/").pop();
    if (address === second) return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ json: { account_id: address, subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "10.0000001", selling_liabilities: "0.0000000" }] } });
  });
  await page.goto("/app/watch");
  await page.getByLabel("Name", { exact: true }).first().fill("First");
  await page.getByLabel("Public address").fill(first);
  await page.getByRole("button", { name: "Add view-only account" }).click();
  await page.getByLabel("Name", { exact: true }).first().fill("Second");
  await page.getByLabel("Public address").fill(second);
  await page.getByRole("button", { name: "Add view-only account" }).click();
  await page.getByRole("button", { name: "Refresh Testnet balances" }).click();
  await expect(page.getByText("Combined balances — incomplete")).toBeVisible();
  await expect(page.getByText("10.0000001 XLM")).toBeVisible();
  const row = page.locator("li").filter({ hasText: first }).first();
  await row.getByLabel("Name").fill("Renamed");
  await row.getByLabel("Name").blur();
  await page.reload();
  await expect(page.locator('input[value="Renamed"]')).toBeVisible();
  await page.locator("li").filter({ hasText: second }).first().getByRole("button", { name: "Remove" }).click();
  await page.reload();
  await expect(page.getByText(second)).toHaveCount(0);
});
