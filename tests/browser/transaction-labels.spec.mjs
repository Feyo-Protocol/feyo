import { test, expect } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";

const account = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 21)).publicKey();
const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 22)).publicKey();
const hash = "ab".repeat(32);

test("labeling, filtering and the label summary survive a reload", async ({ page }) => {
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
    if (path.endsWith("/operations")) {
      body = { _embedded: { records: [
        { id: "4294967298", paging_token: "4294967298", type: "payment", created_at: "2026-12-18T10:00:00Z",
          transaction_hash: hash, transaction_successful: true, source_account: account,
          from: account, to: other, asset_type: "native", amount: "3.0000000" },
        { id: "4294967297", paging_token: "4294967297", type: "payment", created_at: "2026-12-17T10:00:00Z",
          transaction_hash: "cd".repeat(32), transaction_successful: true, source_account: other,
          from: other, to: account, asset_type: "native", amount: "10.0000000" },
      ] } };
    } else if (path.endsWith("/effects")) {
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

  await page.goto("/app/activity");
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByText("Labels and private notes")).toBeVisible();
  await expect(page.getByText(/stored in this browser only/)).toBeVisible();

  await page.getByLabel("New label name").fill("Rent");
  await page.getByRole("button", { name: "Add label" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Label added." })).toBeVisible();

  await page.getByLabel("Label for operation 4294967298").selectOption({ label: "Rent" });
  await page.getByLabel("Private note for operation 4294967298").fill("December rent");
  await page.getByRole("button", { name: "Save label" }).first().click();
  await expect(page.getByText("Current: Rent · December rent")).toBeVisible();

  await page.getByLabel("Filter by label").selectOption("Rent");
  await expect(page.getByText("Current: Rent · December rent")).toBeVisible();
  await expect(page.getByLabel("Label for operation 4294967297")).toHaveCount(0);
  await page.getByLabel("Filter by label").selectOption("all");

  // Labels survive a reload.
  await page.reload();
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByText("Current: Rent · December rent")).toBeVisible();

  // The statement summary shows the same label with reconciling totals.
  await page.goto("/app");
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByTestId("wallet-public-address")).toHaveText(account);
  await page.getByRole("button", { name: "Open account statement", exact: true }).click();
  const statement = page.getByRole("region", { name: "Account statement" });
  await statement.getByLabel("Start date (UTC)").fill("2026-12-16");
  await statement.getByLabel("End date (UTC)").fill("2026-12-18");
  await statement.getByRole("button", { name: "Generate statement" }).click();
  await expect(statement.getByText("Totals by label")).toBeVisible();
  const rentRow = statement.getByRole("row").filter({ hasText: "Rent" });
  await expect(rentRow).toContainText("3.0000000");
  await expect(statement.getByRole("row").filter({ hasText: "No label" }).first()).toContainText("20.0000000");
});
