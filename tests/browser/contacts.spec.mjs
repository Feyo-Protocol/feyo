import { test, expect } from "@playwright/test";
const address = "GAAAAAAAEMKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ";
const similar = "GAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ";
test("keyboard contacts survive reload and warn on typed and linked lookalikes", async ({
  page,
}) => {
  await page.route("https://horizon-testnet.stellar.org/**", (route) =>
    route.fulfill({ status: 404, json: {} }),
  );
  await page.goto("/app");
  await page.locator("#recipient").fill(address);
  const toggle = page.getByText(/Saved recipients \(/);
  await toggle.press("Enter");
  await page.getByLabel("Recipient label").fill("Shop");
  await page.getByRole("button", { name: "Save recipient" }).press("Enter");
  await expect(toggle).toContainText("(1)");
  await page.reload();
  await toggle.press("Enter");
  await page.getByRole("button", { name: "Choose Shop" }).press("Enter");
  await expect(page.locator("#recipient")).toHaveValue(address);
  await expect(page.locator(".recipient-warning")).toHaveCount(0);
  await page.getByLabel("Recipient label").fill("Market");
  await page.getByRole("button", { name: "Rename recipient" }).press("Enter");
  await page.locator("#recipient").fill(similar);
  await expect(page.locator(".recipient-warning mark").first()).toBeVisible();
  await page.goto(
    "/app/requests#v=1&network=testnet&asset=XLM&to=" + similar + "&amount=1",
  );
  await expect(page.locator(".request-panel [role=alert]")).toContainText(
    "Market",
  );
  await page.getByRole("button", { name: "Use request details" }).click();
  await expect(page.locator(".recipients [role=alert]")).toContainText(
    "Lookalike",
  );
  await toggle.press("Enter");
  await page.getByRole("button", { name: "Delete Market" }).press("Enter");
  await expect(page.locator(".recipient-warning")).toHaveCount(0);
});
