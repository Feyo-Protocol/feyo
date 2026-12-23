import { expect, test } from "@playwright/test";

const RECIPIENT = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const SENDER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const TX_HASH = "a".repeat(64);
const FAKE_SECRET = "S" + "A".repeat(55);
const RECOVERY_PHRASE =
  "abandon ability able about above absent absorb abstract absurd abuse access accident";

async function mockFreighter(page, address) {
  await page.addInitScript((publicKey) => {
    window.freighter = true;
    window.addEventListener("message", (event) => {
      const request = event.data;
      if (event.source !== window || request?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      let response = {};
      if (request.type === "REQUEST_ACCESS" || request.type === "REQUEST_PUBLIC_KEY") {
        response = { publicKey };
      } else if (request.type === "REQUEST_CONNECTION_STATUS") {
        response = { isConnected: true };
      } else if (request.type === "REQUEST_ALLOWED_STATUS") {
        response = { isAllowed: true };
      } else if (request.type === "REQUEST_NETWORK_DETAILS") {
        response = {
          networkDetails: {
            network: "TESTNET",
            networkUrl: "https://horizon-testnet.stellar.org",
            networkPassphrase: "Test SDF Network ; September 2015",
          },
        };
      }
      window.postMessage(
        { source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: request.messageId, ...response },
        window.location.origin,
      );
    });
  }, address);
  await page.route("https://horizon-testnet.stellar.org/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ledgers") {
      await route.fulfill({
        json: { _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: 5000000 }] } },
      });
      return;
    }
    await route.fulfill({
      json: {
        account_id: address,
        sequence: "1",
        subentry_count: 0,
        num_sponsoring: 0,
        num_sponsored: 0,
        balances: [{ asset_type: "native", balance: "50.0000000", selling_liabilities: "0" }],
      },
    });
  });
}

test("share target handles a shared request, receipt, address, tampered link, wrong text, and secret", async ({ page }) => {
  // 1. Shared request link -> full details shown, opens /app/requests#... on click
  const requestUrl = `https://feyo-silk.vercel.app/app/requests#v=1&network=testnet&asset=XLM&to=${RECIPIENT}&amount=15.5`;
  await page.goto(`/app/share?title=Feyo&url=${encodeURIComponent(requestUrl)}`);
  const reqCard = page.getByTestId("share-request");
  await expect(reqCard).toBeVisible();
  await expect(reqCard).toContainText(RECIPIENT);
  await expect(reqCard).toContainText("15.5");
  await reqCard.getByRole("link", { name: "Open payment request" }).click();
  await expect(page).toHaveURL(/\/app\/requests#/);
  await expect(page.getByRole("heading", { name: "Review this payment request" })).toBeVisible();

  // 2. Shared receipt link -> shows unverified details, opens /app/receipt#... on click
  const receiptUrl = `https://feyo-silk.vercel.app/app/receipt#v=1&hash=${TX_HASH}&source=${SENDER}&destination=${RECIPIENT}&amount=12.5000000&asset=native`;
  await page.goto(`/app/share?url=${encodeURIComponent(receiptUrl)}`);
  const receiptCard = page.getByTestId("share-receipt");
  await expect(receiptCard).toBeVisible();
  await expect(receiptCard).toContainText(TX_HASH);
  await expect(receiptCard).toContainText(SENDER);
  await expect(receiptCard).toContainText(RECIPIENT);
  await receiptCard.getByRole("link", { name: "Check receipt on Testnet" }).click();
  await expect(page).toHaveURL(/\/app\/receipt#/);
  await expect(page.getByRole("heading", { name: "Claimed, not checked" })).toBeVisible();

  // 3. Shared Stellar address -> shows full address, fills /app recipient without drafting
  await page.goto(`/app/share?text=${encodeURIComponent(RECIPIENT)}`);
  const addressCard = page.getByTestId("share-address");
  await expect(addressCard).toBeVisible();
  await expect(addressCard).toContainText(RECIPIENT);
  await addressCard.getByRole("link", { name: "Start payment to this address" }).click();
  await expect(page).toHaveURL(/\/app#to=/);
  await expect(page.locator("#recipient")).toHaveValue(RECIPIENT);
  await expect(page.getByTestId("shared-recipient-notice")).toBeVisible();

  // 4. Changed / tampered link -> rejected clearly
  const tamperedUrl = `${requestUrl}&extra=evil`;
  await page.goto(`/app/share?url=${encodeURIComponent(tamperedUrl)}`);
  await expect(page.getByTestId("share-invalid")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("changed, incomplete, or invalid");

  // 5. Wrong text -> rejected clearly
  await page.goto(`/app/share?text=${encodeURIComponent("hello not a stellar link")}`);
  await expect(page.getByTestId("share-invalid")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("Unsupported shared content");

  // 6. Secret key -> refused, URL scrubbed, nothing saved to storage
  await page.goto(`/app/share?text=${encodeURIComponent(FAKE_SECRET)}`);
  await expect(page.getByTestId("share-refused-secret")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("secret key or recovery phrase");
  await expect(page).toHaveURL(/\/app\/share$/);
  const storedHasSecret = await page.evaluate((secret) => {
    const all = [
      ...Object.values(localStorage),
      ...Object.values(sessionStorage),
    ].join(" ");
    return all.includes(secret);
  }, FAKE_SECRET);
  expect(storedHasSecret).toBe(false);

  // 7. Recovery phrase -> refused and URL scrubbed
  await page.goto(`/app/share?text=${encodeURIComponent(RECOVERY_PHRASE)}`);
  await expect(page.getByTestId("share-refused-secret")).toBeVisible();
  await expect(page).toHaveURL(/\/app\/share$/);
});

test("share out uses Web Share API when supported and falls back to clipboard on desktop", async ({ page }) => {
  // Desktop fallback (no navigator.share) on /app/requests and /app/receipt
  await page.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.__copied.push(text);
        },
      },
      configurable: true,
    });
  });

  await page.goto("/app/requests");
  await page.locator("#request-recipient").fill(RECIPIENT);
  await page.locator("#request-amount").fill("9.5");
  await page.getByRole("button", { name: "Create request link" }).click();
  await page.getByRole("button", { name: "Share", exact: true }).first().click();
  await expect(page.getByRole("status").first()).toContainText("copied");
  const copiedRequest = await page.evaluate(() => window.__copied.at(-1));
  expect(copiedRequest).toContain("/app/requests#");

  const receiptFragment = `#v=1&hash=${TX_HASH}&source=${SENDER}&destination=${RECIPIENT}&amount=12.5000000&asset=native`;
  await page.goto(`/app/receipt${receiptFragment}`);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByTestId("receipt-claim-share-feedback")).toContainText("copied");
  const copiedReceipt = await page.evaluate(() => window.__copied.at(-1));
  expect(copiedReceipt).toContain(`/app/receipt${receiptFragment}`);

  // Mobile / Web Share supported on /app/receive
  await mockFreighter(page, SENDER);
  await page.addInitScript(() => {
    window.__shared = [];
    Object.defineProperty(navigator, "share", {
      value: async (data) => {
        window.__shared.push(data);
      },
      configurable: true,
    });
    Object.defineProperty(navigator, "canShare", {
      value: () => true,
      configurable: true,
    });
  });

  await page.goto("/app/receive");
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByRole("heading", { name: "Receive on Stellar Testnet" })).toBeVisible();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByRole("region", { name: "Receive Testnet assets" }).getByRole("status")).toContainText("shared");
  const sharedPayload = await page.evaluate(() => window.__shared.at(-1));
  expect(sharedPayload.text).toBe(SENDER);
});
