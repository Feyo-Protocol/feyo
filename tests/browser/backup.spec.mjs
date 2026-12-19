import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
const address = "GAAAAAAAEMKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ";
test("encrypted backup exports and restores recipients into a fresh browser profile", async ({ page, browser }) => {
  await page.goto("/app");
  await page.getByRole("button", { name: "Open encrypted backup", exact: true }).click();
  await page.locator("#recipient").fill(address);
  await page.getByText(/Saved recipients \(/).click();
  await page.getByLabel("Recipient label").fill("Backup shop");
  await page.getByRole("button", { name: "Save recipient" }).click();
  await page.getByLabel("Backup password").fill("fixture-password-only");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export encrypted backup" }).click();
  const download = await pending;
  const contents = await readFile(await download.path());
  expect(contents.toString()).not.toContain(address);
  const context = await browser.newContext();
  try {
    const fresh = await context.newPage();
    await fresh.goto(new URL("/app", page.url()).href);
    await fresh.getByRole("button", { name: "Open encrypted backup", exact: true }).click();
    await fresh.getByLabel("Backup file").setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: contents });
    await fresh.getByLabel("Backup password").fill("fixture-password-only");
    await fresh.getByRole("button", { name: "Preview restore" }).click();
    await expect(fresh.getByText("feyo.testnet.contacts.v1: add")).toBeVisible();
    await fresh.getByRole("button", { name: "Confirm restore and reload" }).click();
    await expect(fresh.getByText(/Saved recipients \(1\)/)).toBeVisible();
    await fresh.getByText(/Saved recipients \(1\)/).click();
    await fresh.getByRole("button", { name: "Choose Backup shop" }).click();
    await expect(fresh.locator("#recipient")).toHaveValue(address);
  } finally { await context.close(); }
});
