import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const seller = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const buyer = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const txHash = "d".repeat(64);
const opId = "9001001";

test("phone-size counter covers 3-tap sale, mid-sale reload, lost connection, 1-to-1 match guard and CSV export", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  // Mock Horizon responses with controllable offline/payment phases.
  const phase = { offline: false, paid: false };
  await page.route("https://horizon-testnet.stellar.org/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (phase.offline) {
      await route.abort("failed");
      return;
    }
    if (path === `/accounts/${seller}/payments`) {
      if (url.searchParams.get("order") === "asc") {
        // EventSource stream: abort cleanly so polling watcher drives checks deterministically.
        await route.abort("aborted");
        return;
      }
      const cursor = url.searchParams.get("cursor");
      const records =
        phase.paid && (!cursor || BigInt(opId) < BigInt(cursor))
          ? [
              {
                id: opId,
                paging_token: opId,
                transaction_hash: txHash,
                transaction_successful: true,
                type: "payment",
                from: buyer,
                to: seller,
                amount: "12.5000000",
                asset_type: "native",
                created_at: new Date().toISOString(),
              },
            ]
          : [];
      await route.fulfill({ json: { _embedded: { records } } });
      return;
    }
    if (path === `/transactions/${txHash}`) {
      await route.fulfill({
        json: {
          hash: txHash,
          ledger: 55100,
          successful: true,
          created_at: new Date().toISOString(),
          source_account: buyer,
          operation_count: 1,
        },
      });
      return;
    }
    if (path === `/transactions/${txHash}/operations`) {
      await route.fulfill({
        json: {
          _embedded: {
            records: [
              {
                id: opId,
                transaction_hash: txHash,
                transaction_successful: true,
                type: "payment",
                source_account: buyer,
                from: buyer,
                to: seller,
                amount: "12.5000000",
                asset_type: "native",
              },
            ],
          },
        },
      });
      return;
    }
    await route.fulfill({ status: 404, json: {} });
  });

  await page.goto("/app/counter");

  // One-time setup: recipient & asset saved once.
  await page.getByLabel("Recipient public address").fill(seller);
  await page.getByRole("button", { name: "Save counter setup" }).click();
  await expect(page.getByTestId("counter-setup-summary")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Type 12.5 on the large number pad.
  const pad = page.getByRole("group", { name: "Number pad" });
  await pad.getByRole("button", { name: "1", exact: true }).click();
  await pad.getByRole("button", { name: "2", exact: true }).click();
  await pad.getByRole("button", { name: "Decimal point", exact: true }).click();
  await pad.getByRole("button", { name: "5", exact: true }).click();
  await expect(page.getByTestId("counter-amount-input")).toHaveValue("12.5");

  // Tap 1 after typing amount: Show QR code.
  await page.getByRole("button", { name: "Show QR code" }).click();
  const activeSale = page.getByTestId("counter-active-sale");
  await expect(activeSale).toBeVisible();
  await expect(activeSale).toContainText("12.5 XLM");
  await expect(page.getByRole("img", { name: /Full-screen QR code for 12\.5 XLM/ })).toBeVisible();
  await expect(page.getByTestId("counter-waiting-banner")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Reload in the middle of the sale — it must be preserved!
  await page.reload();
  await expect(page.getByTestId("counter-active-sale")).toBeVisible();
  await expect(page.getByTestId("counter-active-sale")).toContainText("12.5 XLM");
  await expect(page.getByRole("img", { name: /Full-screen QR code for 12\.5 XLM/ })).toBeVisible();

  // Simulate lost connection: must clearly say "Connection lost" and NOT keep showing "Waiting".
  phase.offline = true;
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByTestId("counter-connection-lost")).toBeVisible();
  await expect(page.getByTestId("counter-connection-lost")).toContainText("Connection lost");
  await expect(page.getByTestId("counter-waiting-banner")).toHaveCount(0);

  // Connection recovers and a matching 12.5 XLM payment arrives -> shows "Possible match", NOT "Verified" yet.
  phase.offline = false;
  phase.paid = true;
  await page.getByRole("button", { name: "Retry connection" }).click();
  await expect(page.getByTestId("counter-possible-match")).toBeVisible();
  await expect(page.getByTestId("counter-sale-state")).toHaveText("Possible match");

  // Tap 2: Check ledger & verify -> shows "Verified".
  await page.getByRole("button", { name: "Check ledger & verify" }).click();
  await expect(page.getByTestId("counter-verified-banner")).toBeVisible();
  await expect(page.getByTestId("counter-sale-state")).toHaveText("Verified");

  // Tap 3: New sale -> back to number pad (3 taps total after typing amount!).
  await page.getByRole("button", { name: "New sale" }).click();
  await expect(page.getByTestId("counter-active-sale")).toHaveCount(0);
  await expect(page.getByTestId("counter-amount-input")).toBeVisible();

  // Start a second equal 12.5 XLM sale: the already-used payment must NOT match it!
  await pad.getByRole("button", { name: "1", exact: true }).click();
  await pad.getByRole("button", { name: "2", exact: true }).click();
  await pad.getByRole("button", { name: "Decimal point", exact: true }).click();
  await pad.getByRole("button", { name: "5", exact: true }).click();
  await page.getByRole("button", { name: "Show QR code" }).click();
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByTestId("counter-waiting-banner")).toBeVisible();
  await expect(page.getByTestId("counter-possible-match")).toHaveCount(0);

  // Cancel this second sale so the daily summary shows verified and cancelled separately.
  await page.getByRole("button", { name: "Cancel sale" }).click();
  await expect(page.getByTestId("summary-bucket-verified")).toContainText("Verified (1)");
  await expect(page.getByTestId("summary-bucket-verified")).toContainText("12.5 XLM");
  await expect(page.getByTestId("summary-bucket-unverified")).toContainText("Unverified (0)");
  await expect(page.getByTestId("summary-bucket-cancelled")).toContainText("Cancelled (1)");
  await expect(page.getByTestId("summary-bucket-cancelled")).toContainText("12.5 XLM");

  // Export CSV and verify separated summaries.
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^feyo-testnet-counter-summary-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = await readFile(await download.path(), "utf8");
  expect(csv).toContain("SUMMARY_VERIFIED");
  expect(csv).toContain("SUMMARY_CANCELLED");
  expect(csv).toContain(txHash);
});
