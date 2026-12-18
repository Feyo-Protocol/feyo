import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
const { xlm } = JSON.parse(
  readFileSync(
    new URL("../fixtures/testnet-rpc.json", import.meta.url),
    "utf8",
  ),
);

for (const scenario of ["confirmed", "conflict", "unavailable", "late", "retry"]) {
  test("optional Testnet RPC check · " + scenario, async ({ page }) => {
    const { txHash: hash, source, destination, ledger } = xlm;
    const amount = scenario === "conflict" ? "2.0000001" : xlm.amount;
    const operation = {
      id: "123",
      type: "payment",
      source_account: source,
      transaction_hash: hash,
      transaction_successful: true,
      asset_type: "native",
      from: source,
      to: destination,
      amount,
    };
    await page.route(
      "https://horizon-testnet.stellar.org/transactions/**",
      (route) =>
        route.fulfill({
          json: route.request().url().includes("/operations")
            ? { _embedded: { records: [operation] } }
            : {
                hash,
                source_account: source,
                ledger,
                successful: true,
                operation_count: 1,
                created_at: "2026-12-18T07:28:00Z",
              },
        }),
    );
    let release;
    const delayed = new Promise((resolve) => {
      release = resolve;
    });
    let calls = 0;
    await page.route(
      "https://soroban-testnet.stellar.org/**",
      async (route) => {
        calls++;
        expect(route.request().postDataJSON()).toEqual({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: { hash },
        });
        if (scenario === "late") await delayed;
        await route.fulfill({
          status: scenario === "unavailable" || (scenario === "retry" && calls === 2) ? 503 : 200,
          json: { jsonrpc: "2.0", id: 1, result: scenario === "retry" && calls === 1 ? { ...xlm, ledger: ledger + 1 } : xlm },
        });
      },
    );
    await page.goto("/app");
    const panel = page.locator("#verify");
    await panel.getByLabel("Transaction hash").fill(hash);
    await panel.getByLabel("Expected source").fill(source);
    await panel.getByLabel("Expected destination").fill(destination);
    await panel.getByLabel("Exact amount").fill(amount);
    await panel
      .getByRole("button", { name: /Verify expected payment/ })
      .click();
    const button = panel.getByRole("button", {
      name: "Cross-check with Stellar RPC",
    });
    await expect(button).toBeVisible();
    expect(calls).toBe(0);
    await button.click();
    await expect.poll(() => calls).toBe(1);
    if (scenario === "late") {
      await panel.getByLabel("Exact amount").fill("3");
      release();
      await page.waitForLoadState("networkidle");
      await expect(panel.locator(".verification-result")).toHaveCount(0);
    } else {
      await expect(panel).toContainText(
        {
          confirmed: "Both sources agree",
          conflict: "Conflict in amount",
          unavailable: "Unavailable. Try again later",
          retry: "Conflict in ledger",
        }[scenario],
      );
      if (scenario === "retry") {
        await button.click();
        await expect(panel).toContainText("Unavailable. Try again later");
        await expect(panel.getByRole("heading", { name: "Conflict between Horizon and Stellar RPC" })).toBeVisible();
        await expect(panel.getByRole("alert")).toContainText("Unresolved conflict in ledger");
        await button.click();
        await expect(panel).toContainText("Both sources agree");
        await expect(panel.getByRole("heading", { name: "Verified", exact: true })).toBeVisible();
        await expect(panel.getByRole("alert")).toHaveCount(0);
      }
      if (scenario === "conflict")
        await expect(
          panel.locator(".verification-result.danger"),
        ).toBeVisible();
    }
  });
}
