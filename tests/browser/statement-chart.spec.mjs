import { test, expect } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";

const account = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 23)).publicKey();

async function setup(page) {
  await page.addInitScript(({ account }) => {
    window.freighter = true;
    window.addEventListener("message", (event) => {
      const request = event.data;
      if (event.source !== window || request?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      let response = {};
      if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(request.type)) response = { publicKey: account };
      else if (request.type === "REQUEST_CONNECTION_STATUS") response = { isConnected: true };
      else if (request.type === "REQUEST_ALLOWED_STATUS") response = { isAllowed: true };
      else if (request.type === "REQUEST_NETWORK_DETAILS") response = { networkDetails: { network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" } };
      window.postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: request.messageId, ...response }, window.location.origin);
    });
  }, { account });
  await page.route("https://horizon-testnet.stellar.org/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body;
    if (path.endsWith("/effects")) {
      body = { _embedded: { records: [
        { id: "0000000004294967296-0000000001", paging_token: "4294967296-1", account, created_at: "2026-12-16T10:00:00Z", type: "account_created", starting_balance: "10" },
        { id: "0000000004294967297-0000000001", paging_token: "4294967297-1", account, created_at: "2026-12-17T10:00:00Z", type: "account_credited", asset_type: "native", amount: "10" },
        { id: "0000000004294967298-0000000001", paging_token: "4294967298-1", account, created_at: "2026-12-18T10:00:00Z", type: "account_debited", asset_type: "native", amount: "3" },
      ] } };
    } else if (path.endsWith("/transactions")) {
      body = { _embedded: { records: [] } };
    } else if (path === "/ledgers/2") {
      body = { sequence: 2, closed_at: "2026-12-18T10:00:00Z" };
    } else {
      body = { account_id: account, sequence: "1000", subentry_count: 0, num_sponsored: 0, num_sponsoring: 0,
        signers: [{ key: account, type: "ed25519_public_key", weight: 1 }], thresholds: { med_threshold: 1 },
        balances: [{ asset_type: "native", balance: "17.0000000", selling_liabilities: "0.0000000" }] };
    }
    await route.fulfill({ status: 200, headers: { "Latest-Ledger": "2", "Access-Control-Expose-Headers": "Latest-Ledger" }, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/app");
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByTestId("wallet-public-address")).toHaveText(account);
  await page.getByRole("button", { name: "Open account statement", exact: true }).click();
  const statement = page.getByRole("region", { name: "Account statement" });
  await statement.getByLabel("Start date (UTC)").fill("2026-12-16");
  await statement.getByLabel("End date (UTC)").fill("2026-12-18");
  await statement.getByRole("button", { name: "Generate statement" }).click();
  await expect(statement.getByText("Balance over time")).toBeVisible();
  return statement;
}

test("balance chart has a table version, keyboard focus and period comparison", async ({ page }) => {
  const statement = await setup(page);
  const chart = statement.getByRole("img", { name: /XLM balance over time/ });
  await expect(chart).toBeVisible();
  await chart.focus();
  await expect(chart).toBeFocused();
  await statement.getByText("Balance chart as a table").click();
  await expect(statement.getByRole("cell", { name: "17.0000000" }).first()).toBeVisible();

  await statement.getByLabel("Second period start (UTC)").fill("2026-12-17");
  await statement.getByLabel("Second period end (UTC)").fill("2026-12-17");
  await statement.getByRole("button", { name: "Compare periods" }).click();
  await expect(statement.getByText(/different lengths/)).toBeVisible();
  await expect(statement.getByRole("columnheader", { name: "Money in (first)" })).toBeVisible();
});

test("chart works at 390px in both themes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const statement = await setup(page);
  await expect(statement.getByRole("img", { name: /XLM balance over time/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await expect(statement.getByRole("img", { name: /XLM balance over time/ })).toBeVisible();
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await expect(statement.getByRole("img", { name: /XLM balance over time/ })).toBeVisible();
});
