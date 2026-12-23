import { expect, test } from "@playwright/test";

const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const RECIPIENT = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const PASSPHRASE = "Test SDF Network ; September 2015";
const OLD_HASH = "a".repeat(64);

async function mockFreighter(page, address) {
  await page.addInitScript((publicKey) => {
    window.freighter = true;
    window.addEventListener("message", (event) => {
      const request = event.data;
      if (event.source !== window || request?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      let response = {};
      if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(request.type)) {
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
}

test("detects Testnet reset, shows notice and Start again checklist, keeps user data, and marks old receipts from before the reset", async ({ page }) => {
  await mockFreighter(page, ACCOUNT);

  await page.addInitScript(
    ({ account, recipient, passphrase, oldHash }) => {
      // Previously observed high Testnet ledger before the reset
      localStorage.setItem(
        "feyo.testnet.network-epoch.v1",
        JSON.stringify({
          version: 1,
          networkPassphrase: passphrase,
          highestLedger: 950000,
          observedAt: "2026-12-18T10:00:00.000Z",
        }),
      );
      // Pre-reset saved recipient
      localStorage.setItem(
        "feyo.contacts.v1",
        JSON.stringify({
          version: 1,
          contacts: [{ label: "Alice", address: recipient }],
        }),
      );
      // Pre-reset finished payment history receipt
      localStorage.setItem(
        `feyo.testnet.payment-history.v1.${account}`,
        JSON.stringify({
          version: 1,
          entries: [
            {
              transactionHash: oldHash,
              source: account,
              destination: recipient,
              amountStroops: "50000000",
              asset: { type: "native", code: "XLM" },
              outcome: "verified",
              ledger: 940000,
              finishedAt: "2026-12-18T09:00:00.000Z",
              lastCheckedAt: "2026-12-18T09:01:00.000Z",
              lastCheck: "verified",
              lastCheckedLedger: 940000,
            },
          ],
        }),
      );
    },
    { account: ACCOUNT, recipient: RECIPIENT, passphrase: PASSPHRASE, oldHash: OLD_HASH },
  );

  await page.route("https://horizon-testnet.stellar.org/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") {
      await route.fulfill({
        json: {
          network_passphrase: PASSPHRASE,
          history_latest_ledger: 420,
          history_elder_ledger: 1,
        },
      });
      return;
    }
    if (path === "/ledgers") {
      await route.fulfill({
        json: {
          _embedded: { records: [{ sequence: 420, base_reserve_in_stroops: 5_000_000 }] },
        },
      });
      return;
    }
    await route.fulfill({ status: 404, json: {} });
  });

  let reads = 0;
  page.on("request", (request) => { if (request.url().startsWith("https://horizon-testnet.stellar.org")) reads++; });
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "Connect Freighter" })).toBeVisible();
  expect(reads).toBe(0); // no network read before the user connects
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByTestId("wallet-public-address")).toHaveText(ACCOUNT);

  // 1. Reset notice and announcement link are visible
  const notice = page.getByTestId("testnet-reset-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Stellar Testnet was reset");
  await expect(
    notice.getByRole("link", { name: /Stellar Testnet reset announcements/i }),
  ).toHaveAttribute("href", /developers\.stellar\.org/);

  // 2. Start again checklist covers funding, trustlines, privacy data review, and recipient addresses
  const checklist = page.getByTestId("testnet-reset-checklist");
  await expect(checklist).toBeVisible();
  await expect(checklist).toContainText("Fund your account again");
  await expect(checklist).toContainText("Add trustlines again");
  await expect(checklist.getByRole("link", { name: /Privacy/i })).toHaveAttribute("href", "/app/privacy");
  await expect(checklist).toContainText("Saved recipients still work");

  // 3. Saved recipient was NOT deleted
  const contactsSaved = await page.evaluate(() => localStorage.getItem("feyo.contacts.v1"));
  expect(contactsSaved).toContain(RECIPIENT);

  // 4. Old payment history receipt is marked "From before the reset"
  const historyItem = page.getByTestId("payment-history-item");
  await expect(historyItem).toBeVisible();
  await expect(historyItem).toContainText("From before the reset");
  await expect(page.getByTestId("history-pre-reset-label")).toContainText("from before the reset");
});

test("normal unfunded account does not show a Testnet reset false alarm", async ({ page }) => {
  await mockFreighter(page, ACCOUNT);
  await page.addInitScript((passphrase) => {
    localStorage.setItem(
      "feyo.testnet.network-epoch.v1",
      JSON.stringify({
        version: 1,
        networkPassphrase: passphrase,
        highestLedger: 1000,
        observedAt: "2026-12-18T10:00:00.000Z",
      }),
    );
  }, PASSPHRASE);

  await page.route("https://horizon-testnet.stellar.org/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") {
      await route.fulfill({
        json: {
          network_passphrase: PASSPHRASE,
          history_latest_ledger: 1020,
          history_elder_ledger: 1,
        },
      });
      return;
    }
    await route.fulfill({ status: 404, json: {} });
  });

  await page.goto("/app");
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByTestId("wallet-public-address")).toHaveText(ACCOUNT);
  await expect(page.getByText("Account not funded")).toBeVisible();
  await expect(page.getByTestId("testnet-reset-notice")).toHaveCount(0);
});
