import { test, expect } from "@playwright/test";
import { Account, Asset, Memo, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

const source = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const passphrase = "Test SDF Network ; September 2015";

function xdr(operation, memo) {
  let builder = new TransactionBuilder(new Account(source, "123"), {
    fee: "100", networkPassphrase: passphrase,
  }).addOperation(operation).setTimeout(300);
  if (memo) builder = builder.addMemo(Memo.text(memo));
  return builder.build().toXDR();
}

async function inspect(page, value) {
  await page.getByLabel("Transaction XDR").fill(value);
  await page.getByRole("button", { name: "Explain transaction" }).focus();
  await page.keyboard.press("Enter");
}

test("mobile keyboard inspector explains classic payment without external requests", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const external = [];
  page.on("request", req => {
    if (req.url().includes("horizon-testnet.stellar.org") || req.url().includes("soroban-testnet.stellar.org")) external.push(req.url());
  });
  await page.goto("/app/inspect");
  await inspect(page, xdr(Operation.payment({ destination, asset: Asset.native(), amount: "1.0000000" })));
  await expect(page.getByTestId("inspection-result")).toContainText("Transfer an asset");
  await expect(page.getByTestId("inspection-result")).toContainText(destination);
  await expect(page.getByTestId("inspection-result")).toContainText("This does not mean the transaction is safe");
  expect(external).toEqual([]);
  const overflowing = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflowing).toBe(false);
});

test("signer changes and account merges are marked critical", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/inspect");
  await inspect(page, xdr(Operation.setOptions({ masterWeight: 0 })));
  await expect(page.getByTestId("inspection-result")).toContainText("CRITICAL");
  await expect(page.getByTestId("inspection-result")).toContainText("signer or threshold changes");
  await inspect(page, xdr(Operation.accountMerge({ destination })));
  await expect(page.getByTestId("inspection-result")).toContainText("CRITICAL");
  await expect(page.getByTestId("inspection-result")).toContainText("permanently close");
});

test("invalid XDR reports a clear error; memo text is rendered, not executed", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/inspect");
  await inspect(page, "not base64!");
  await expect(page.locator("main").getByRole("alert")).toContainText("base64");
  const malicious = "<img src=x onerror=1>";
  await inspect(page, xdr(Operation.payment({ destination, asset: Asset.native(), amount: "1" }), malicious));
  await expect(page.getByTestId("inspection-result")).toContainText(malicious);
  await expect(page.getByTestId("inspection-result").locator("img")).toHaveCount(0);
  await inspect(page, xdr(Operation.manageData({ name: "<img src=x>", value: "<script>alert(1)</script>" })));
  await expect(page.getByTestId("inspection-result")).toContainText("<script>alert(1)</script>");
  await expect(page.getByTestId("inspection-result").locator("script, img")).toHaveCount(0);
});

test("switching network changes the hash choice without enabling mainnet payments", async ({ page }) => {
  await page.goto("/app/inspect");
  const value = xdr(Operation.payment({ destination, asset: Asset.native(), amount: "1" }));
  await inspect(page, value);
  await expect(page.getByTestId("inspection-result")).toBeVisible();
  await page.getByLabel("Network passphrase used to compute the hash").selectOption("mainnet");
  await expect(page.getByTestId("inspection-result")).toHaveCount(0);
  await expect(page.locator("main")).toContainText("Feyo does not support Mainnet payments");
  await inspect(page, value);
  await expect(page.getByTestId("inspection-result")).toContainText("mainnet");
});
