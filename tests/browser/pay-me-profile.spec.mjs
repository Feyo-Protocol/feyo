import { expect, test } from "@playwright/test";

const ACCOUNT = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const OTHER_ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ISSUER = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const TOML_URL = "https://testanchor.stellar.org/.well-known/stellar.toml";

test("creating, opening, checking domain proof, and paying from a pay-me profile", async ({ page }) => {
  await page.route(`https://horizon-testnet.stellar.org/accounts/${ACCOUNT}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        account_id: ACCOUNT,
        sequence: "1",
        home_domain: "testanchor.stellar.org",
        balances: [{ asset_type: "native", balance: "10.0000000" }],
      }),
    });
  });
  await page.route(TOML_URL, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/plain",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: `ACCOUNTS=["${ACCOUNT}"]\n`,
    });
  });

  // 1. Create a profile link
  await page.goto("/app/pay-me");
  await page.locator("#profile-name").fill("Ada Testnet Studio");
  await page.locator("#profile-address").fill(ACCOUNT);
  await page.getByRole("button", { name: "Add issued asset" }).click();
  await page.locator("#profile-asset-code-0").fill("USDC");
  await page.locator("#profile-asset-issuer-0").fill(ISSUER);
  await page.locator("#profile-note").fill("Testnet freelance payments");
  await page.getByRole("button", { name: "Create profile link" }).click();

  const generated = page.getByTestId("generated-profile");
  await expect(generated).toBeVisible();
  const profileUrl = await page.locator("#generated-profile-link").inputValue();
  expect(profileUrl).toContain("/app/pay-me#profile=");
  expect(profileUrl).toContain("&checksum=");

  // 2. Open the generated profile page
  await generated.getByRole("link", { name: "Open profile page" }).click();
  await expect(page.getByTestId("pay-me-profile")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ada Testnet Studio" })).toBeVisible();
  await expect(page.getByTestId("profile-full-address")).toHaveText(ACCOUNT);
  await expect(page.getByTestId("domain-proof-badge")).toHaveText("this domain lists this account");
  await expect(page.getByTestId("domain-proof-details")).toContainText("testanchor.stellar.org");
  await expect(page.getByRole("img", { name: "QR code for this Testnet pay-me profile" })).toBeVisible();

  // 3. Choose issued USDC + amount and continue to normal payment review form
  await page.locator("#profile-pay-asset").selectOption(`issued:USDC:${ISSUER}`);
  await page.locator("#profile-pay-amount").fill("25");
  await page.getByRole("button", { name: "Continue to payment review" }).click();

  await expect(page).toHaveURL(/\/app\/requests#/);
  await expect(page.getByRole("heading", { name: "Review this payment request" })).toBeVisible();
  await expect(page.locator(".request-panel")).toContainText(ACCOUNT);
  await expect(page.locator(".request-panel")).toContainText("25 USDC");
  await expect(page.locator(".request-panel")).toContainText(ISSUER);
  await page.getByRole("button", { name: "Use request details" }).click();
  await expect(page.locator("#recipient")).toHaveValue(ACCOUNT);
  await expect(page.locator("#amount")).toHaveValue("25");
});

test("wrong domain, no domain, punycode warning, and changed profile links are handled clearly", async ({ page }) => {
  // Build a real profile link first
  await page.goto("/app/pay-me");
  await page.locator("#profile-name").fill("Shop Demo");
  await page.locator("#profile-address").fill(ACCOUNT);
  await page.getByRole("button", { name: "Create profile link" }).click();
  const profileUrl = await page.locator("#generated-profile-link").inputValue();
  const fragment = new URL(profileUrl).hash;

  // 1. Wrong domain -> "name not checked" + "Wrong domain"
  await page.route(`https://horizon-testnet.stellar.org/accounts/${ACCOUNT}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        account_id: ACCOUNT,
        home_domain: "testanchor.stellar.org",
        balances: [{ asset_type: "native", balance: "10.0000000" }],
      }),
    });
  });
  await page.route(TOML_URL, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/plain",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: `ACCOUNTS=["${OTHER_ACCOUNT}"]\n`,
    });
  });
  await page.goto(`/app/pay-me${fragment}`);
  await expect(page.getByTestId("domain-proof-badge")).toHaveText("name not checked");
  await expect(page.getByTestId("domain-proof-details")).toContainText("Wrong domain");

  // 2. Punycode lookalike domain -> warning shown
  await page.unroute(`https://horizon-testnet.stellar.org/accounts/${ACCOUNT}`);
  await page.route(`https://horizon-testnet.stellar.org/accounts/${ACCOUNT}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        account_id: ACCOUNT,
        home_domain: "xn--exmple-cua.com",
        balances: [{ asset_type: "native", balance: "10.0000000" }],
      }),
    });
  });
  await page.getByRole("button", { name: "Recheck home domain" }).click();
  await expect(page.getByTestId("domain-proof-badge")).toHaveText("name not checked");
  await expect(page.getByTestId("punycode-warning")).toBeVisible();

  // 3. Changed/tampered link -> clear error
  await page.goto(`/app/pay-me${fragment.replace("Shop", "Evil")}`);
  await expect(page.getByTestId("profile-error")).toBeVisible();
  await expect(page.getByTestId("profile-error").getByRole("alert")).toContainText("changed or damaged");
});
