import { AxeBuilder } from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";

const key = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 23));
const account = key.publicKey();
const passphrase = "Test SDF Network ; September 2015";
const snapshotAt = "2026-12-20T23:59:59Z";

function opId(seq) {
  return ((BigInt(1) << BigInt(32)) + BigInt(seq)).toString();
}

function makeEffect(seq, type, createdAt, extra = {}) {
  const token = `${opId(seq)}-1`;
  return {
    id: `${opId(seq).padStart(19, "0")}-0000000001`,
    paging_token: token,
    account,
    created_at: createdAt,
    type,
    ...extra,
  };
}

async function setupStatementFixture(page, { unreconciled = false, theme = "light" } = {}) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(({ account, passphrase, theme }) => {
    localStorage.setItem("feyo.theme.v1", theme);
    window.freighter = true;
    window.addEventListener("message", (event) => {
      const request = event.data;
      if (event.source !== window || request?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      let response = {};
      if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(request.type)) response = { publicKey: account };
      else if (request.type === "REQUEST_CONNECTION_STATUS") response = { isConnected: true };
      else if (request.type === "REQUEST_ALLOWED_STATUS") response = { isAllowed: true };
      else if (request.type === "REQUEST_NETWORK_DETAILS") response = { networkDetails: { network: "TESTNET", networkPassphrase: passphrase } };
      window.postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: request.messageId, ...response }, window.location.origin);
    });
  }, { account, passphrase, theme });

  // Build deterministic history across Dec 10–20:
  // Opening before Dec 11: 10 XLM
  // Dec 11–13 (3 days): +5 XLM, -2 XLM, fee 100 stroops (0.0000100 XLM) -> balance 12.9999900
  // Dec 14–19 (6 days): +8 XLM, -1 XLM, fee 200 stroops (0.0000200 XLM) -> balance 19.9999700
  const effects = [
    makeEffect(1, "account_created", "2026-12-09T10:00:00Z", { starting_balance: "10" }),
    makeEffect(2, "account_credited", "2026-12-11T10:00:00Z", { asset_type: "native", amount: "5" }),
    makeEffect(3, "account_debited", "2026-12-12T15:00:00Z", { asset_type: "native", amount: "2" }),
    makeEffect(4, "account_credited", "2026-12-15T09:00:00Z", { asset_type: "native", amount: "8" }),
    makeEffect(5, "account_debited", "2026-12-18T16:00:00Z", { asset_type: "native", amount: "1" }),
    ...(unreconciled ? [makeEffect(6, "future_unknown_effect", "2026-12-18T17:00:00Z", {})] : []),
  ];

  const transactions = [
    {
      paging_token: opId(3),
      hash: "a".repeat(64),
      fee_account: account,
      fee_charged: "100",
      successful: true,
      created_at: "2026-12-12T15:00:00Z",
    },
    {
      paging_token: opId(5),
      hash: "b".repeat(64),
      fee_account: account,
      fee_charged: "200",
      successful: true,
      created_at: "2026-12-18T16:00:00Z",
    },
  ];

  await page.route("https://soroban-testnet.stellar.org/**", (route) => route.abort());
  await page.route("https://horizon-testnet.stellar.org/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body;
    if (path === "/ledgers") {
      body = { _embedded: { records: [{ sequence: 2, base_reserve_in_stroops: 5000000, closed_at: snapshotAt }] } };
    } else if (path === "/ledgers/2") {
      body = { sequence: 2, closed_at: snapshotAt };
    } else if (path.endsWith("/effects")) {
      body = { _embedded: { records: effects } };
    } else if (path.endsWith("/transactions")) {
      body = { _embedded: { records: transactions } };
    } else if (path === `/accounts/${account}`) {
      body = {
        account_id: account,
        sequence: "1000",
        subentry_count: 0,
        num_sponsored: 0,
        num_sponsoring: 0,
        signers: [{ key: account, type: "ed25519_public_key", weight: 1 }],
        thresholds: { med_threshold: 1 },
        balances: [{ asset_type: "native", balance: unreconciled ? "18.9999700" : "19.9999700", selling_liabilities: "0.0000000" }],
      };
    } else {
      body = {};
    }
    await route.fulfill({
      status: 200,
      headers: { "Latest-Ledger": "2", "Access-Control-Expose-Headers": "Latest-Ledger" },
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });

  await page.goto("/app");
  await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByTestId("wallet-public-address")).toHaveText(account);
  await page.getByRole("button", { name: "Open account statement", exact: true }).click();
  return page.getByRole("region", { name: "Account statement", exact: true });
}

for (const theme of ["light", "dark"]) {
  test(`balance step chart and two-period comparison work at 390px, with keyboard and pass a11y (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const panel = await setupStatementFixture(page, { theme });

    // Generate statement for Dec 14–19
    await panel.getByLabel("Start date (UTC)").fill("2026-12-14");
    await panel.getByLabel("End date (UTC)").fill("2026-12-19");
    await panel.getByRole("button", { name: "Generate statement" }).click();

    // Balance chart renders as strictly stepped SVG with closing balance parity
    const chart = panel.getByTestId("statement-balance-chart");
    await expect(chart).toBeVisible();
    await expect(chart.getByTestId("chart-closing-value")).toHaveText("19.9999700 XLM");
    const pathD = await chart.getByTestId("statement-step-path").getAttribute("d");
    expect(pathD).toMatch(/^M[0-9.]+ [0-9.]+(?:[HV][0-9.]+)+$/);

    // Keyboard navigation across chart points
    const focusContainer = chart.getByTestId("statement-chart-focus-container");
    await focusContainer.focus();
    await expect(focusContainer).toBeFocused();
    await page.keyboard.press("End");
    await expect(chart.getByTestId("statement-point-readout")).toContainText("19.9999700 XLM");
    await page.keyboard.press("Home");
    await expect(chart.getByTestId("statement-point-readout")).toContainText("12.9999900 XLM");

    // Screen-reader table toggle works via keyboard/click
    await chart.getByRole("button", { name: "Show data table" }).click();
    await expect(chart.locator("table.statement-data-table")).toBeVisible();

    // Compare two periods of DIFFERENT lengths: Period A (3 days: Dec 11–13) vs Period B (6 days: Dec 14–19)
    await panel.getByLabel("Period A start (UTC)").fill("2026-12-11");
    await panel.getByLabel("Period A end (UTC)").fill("2026-12-13");
    await panel.getByLabel("Period B start (UTC)").fill("2026-12-14");
    await panel.getByLabel("Period B end (UTC)").fill("2026-12-19");
    await panel.getByRole("button", { name: "Compare periods" }).click();

    await expect(panel.getByTestId("period-length-warning")).toBeVisible();
    await expect(panel.getByTestId("period-length-warning")).toContainText("3 days");
    await expect(panel.getByTestId("period-length-warning")).toContainText("6 days");

    const xlmCompare = panel.getByTestId("comparison-asset-XLM");
    await expect(xlmCompare).toContainText("5.0000000"); // Period A money in
    await expect(xlmCompare).toContainText("8.0000000"); // Period B money in
    await expect(xlmCompare).toContainText("+3.0000000"); // Money in diff
    await expect(xlmCompare).toContainText("0.0000100"); // Period A fee
    await expect(xlmCompare).toContainText("0.0000200"); // Period B fee
    await expect(xlmCompare).toContainText("+0.0000100"); // Fee diff

    // No horizontal overflow at 390px
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Zero serious or critical accessibility violations in this theme
    const { violations } = await new AxeBuilder({ page }).include('[aria-label="Account statement"]').analyze();
    const serious = violations.filter(({ impact }) => impact === "serious" || impact === "critical");
    expect(serious).toEqual([]);
  });
}

test("unreconciled statement displays a prominent warning on the chart and never hides it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await setupStatementFixture(page, { unreconciled: true });
  await panel.getByLabel("Start date (UTC)").fill("2026-12-14");
  await panel.getByLabel("End date (UTC)").fill("2026-12-19");
  await panel.getByRole("button", { name: "Generate statement" }).click();

  const chart = panel.getByTestId("statement-balance-chart");
  await expect(chart.getByTestId("chart-unreconciled-warning")).toBeVisible();
  await expect(chart.getByTestId("chart-unreconciled-warning")).toContainText("-1.0000000 XLM");
  await expect(chart.getByTestId("statement-discrepancy-path")).toHaveAttribute("d", /^M[0-9.]+ [0-9.]+V[0-9.]+$/);
  await expect(chart.getByTestId("statement-balance-svg")).toContainText("Not reconciled");
  await expect(chart.getByTestId("chart-closing-value")).toHaveText("18.9999700 XLM");
});
