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

test("menu opens workspace pages separately to avoid interrupting an active draft", async ({ page }) => {
  await page.goto("/app");
  await page.getByText("Workspace pages", { exact: true }).click();
  const menu = page.getByRole("navigation", { name: "Workspace menu" });
  for (const name of ["Payment workspace", "Batch payouts", "Payment requests", "Receive", "Transaction inspector", "Receipt verification", "Service status", "Activity", "Assets", "Saved recipients"]) {
    await expect(menu.getByRole("link", { name: new RegExp(name) })).toHaveAttribute("target", "_blank");
  }
});
