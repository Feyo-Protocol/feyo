import { test, expect } from "@playwright/test";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { readFile } from "node:fs/promises";
const key = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 19));
const account = key.publicKey(), sponsor = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 18)).publicKey();
const passphrase = "Test SDF Network ; September 2015";
const balanceId = "00000000" + "ab".repeat(32);
const stamp = "2026-12-18T10:00:00Z";
const record = { id: balanceId, paging_token: "123-" + balanceId, sponsor, asset: "native", amount: "2.0000000", claimants: [{ destination: account, predicate: { unconditional: true } }] };
async function setup(page, mode = "approve") {
  const state = { submissions: 0, available: false, hash: "", envelope: "", lost: false };
  await page.exposeFunction("__signClaim", xdr => {
    const tx = TransactionBuilder.fromXDR(xdr, passphrase); tx.sign(key);
    return tx.toXDR();
  });
  await page.addInitScript(({ account, passphrase, mode }) => {
    window.freighter = true;
    window.addEventListener("message", async event => {
      const request = event.data;
      if (event.source !== window || request?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      let response = {};
      if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(request.type)) response = { publicKey: account };
      else if (request.type === "REQUEST_CONNECTION_STATUS") response = { isConnected: true };
      else if (request.type === "REQUEST_ALLOWED_STATUS") response = { isAllowed: true };
      else if (request.type === "REQUEST_NETWORK_DETAILS") response = { networkDetails: { network: "TESTNET", networkPassphrase: passphrase } };
      else if (request.type === "SUBMIT_TRANSACTION") response = mode === "decline" ? { apiError: { code: -4, message: "declined" } } : { signedTransaction: await window.__signClaim(request.transactionXdr), signerAddress: account };
      window.postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: request.messageId, ...response }, window.location.origin);
    });
  }, { account, passphrase, mode });
  await page.route("https://horizon-testnet.stellar.org/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    let body, status = 200;
    if (req.method() === "POST") {
      state.submissions++;
      state.envelope = new URLSearchParams(req.postData()).get("tx");
      const decoded = TransactionBuilder.fromXDR(state.envelope, passphrase);
      state.hash = Buffer.from(decoded.hash()).toString("hex");
      expect(decoded.operations).toHaveLength(1);
      expect(decoded.operations[0].type).toBe("claimClaimableBalance");
      expect(decoded.operations[0].balanceId).toBe(balanceId);
      if (state.lost) { await route.abort(); return; }
      state.available = true; body = { hash: state.hash };
    } else if (path.startsWith("/transactions/")) {
      if (state.available && path.endsWith(state.hash)) body = { hash: state.hash, ledger: 1, successful: true, envelope_xdr: state.envelope };
      else { status = 404; body = {}; }
    } else if (path === "/claimable_balances" || path === "/claimable_balances/" + balanceId) {
      const item = mode === "expired" ? { ...record, claimants: [{ destination: account, predicate: { abs_before_epoch: "1" } }] } : record;
      body = path === "/claimable_balances" ? { _embedded: { records: [item] } } : item;
    } else if (path === "/fee_stats") body = { last_ledger_base_fee: "100", fee_charged: { p70: "100" } };
    else if (path === "/ledgers") body = { _embedded: { records: [{ base_reserve_in_stroops: 5000000, closed_at: stamp }] } };
    else if (path === "/ledgers/2") body = { sequence: 2, closed_at: stamp };
    else if (path.endsWith("/effects")) body = { _embedded: { records: [
      { id: "0000000004294967297-0000000001", paging_token: "4294967297-1", account, created_at: "2026-12-17T10:00:00Z", type: "account_created", starting_balance: "10" },
      { id: "0000000004294967298-0000000001", paging_token: "4294967298-1", account, created_at: stamp, type: "account_credited", asset_type: "native", amount: "2" },
    ] } };
    else if (path.endsWith("/transactions")) body = { _embedded: { records: [] } };
    else body = { account_id: account, sequence: "1000", subentry_count: 0, num_sponsored: 0, num_sponsoring: 0,
      signers: [{ key: account, type: "ed25519_public_key", weight: 1 }], thresholds: { med_threshold: 1 },
      balances: [{ asset_type: "native", balance: "12.0000000", selling_liabilities: "0.0000000" }] };
    await route.fulfill({ status, headers: { "Latest-Ledger": "2", "Access-Control-Expose-Headers": "Latest-Ledger" }, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/app"); await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByTestId("wallet-public-address")).toHaveText(account);
  await page.getByRole("button", { name: "Open account statement", exact: true }).click();
  if (await page.getByRole("button", { name: "Open claimable balances", exact: true }).count()) await page.getByRole("button", { name: "Open claimable balances", exact: true }).click();
  return state;
}
const claimPanel = page => page.getByRole("region", { name: "Claimable balances", exact: true });
async function review(page) {
  const panel = claimPanel(page);
  await panel.getByRole("button", { name: "Check claimable balances" }).click();
  await expect(panel).toContainText(balanceId);
  await panel.getByRole("button", { name: "Review claim" }).click();
  await expect(panel).toContainText("Not signed · Not submitted");
  await panel.getByLabel("I reviewed this exact claim and fee.").check();
  await panel.getByRole("button", { name: "Sign claim in Freighter" }).click();
  return panel;
}
test("claim is separately reviewed, signed and submitted, then matched by exact hash", async ({ page }) => {
  const state = await setup(page);
  const panel = await review(page);
  await expect(panel).toContainText("Claim signed and saved");
  expect(state.submissions).toBe(0);
  await panel.getByRole("button", { name: "Submit claim" }).click();
  await expect(panel).toContainText("Claim confirmed on Testnet by exact transaction hash");
  expect(state.submissions).toBe(1);
});
test("declined and expired claims do not submit", async ({ page }) => {
  const state = await setup(page, "decline");
  const panel = await review(page);
  await expect(panel).toContainText("Signature declined");
  expect(state.submissions).toBe(0);
});
test("expired condition cannot be reviewed", async ({ page }) => {
  const state = await setup(page, "expired"), panel = claimPanel(page);
  await panel.getByRole("button", { name: "Check claimable balances" }).click();
  await expect(panel).toContainText("Expired");
  await expect(panel.getByRole("button", { name: "Review claim" })).toBeDisabled();
  expect(state.submissions).toBe(0);
});
test("lost response remains uncertain; a later exact hash resolves it", async ({ page }) => {
  const state = await setup(page), panel = await review(page);
  await expect(panel).toContainText("Claim signed and saved");
  state.lost = true;
  await panel.getByRole("button", { name: "Submit claim" }).click();
  await expect(panel).toContainText("Claim result is uncertain");
  state.available = true;
  await panel.getByRole("button", { name: "Check claim result" }).click();
  await expect(panel).toContainText("Claim confirmed");
  expect(state.submissions).toBe(1);
});
test("selects statement dates and downloads reconciled CSV", async ({ page }) => {
  await setup(page);
  const panel = page.getByRole("region", { name: "Account statement", exact: true });
  await panel.getByLabel("Start date (UTC)").fill("2026-12-18");
  await panel.getByLabel("End date (UTC)").fill("2026-12-18");
  await panel.getByRole("button", { name: "Generate statement" }).click();
  await expect(panel).toContainText("Reconciled against observed ledger balance");
  const event = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download statement CSV" }).click();
  const download = await event;
  expect(download.suggestedFilename()).toBe("feyo-testnet-statement-2026-12-18-2026-12-18.csv");
  const csv = await readFile(await download.path(), "utf8");
  expect(csv).toContain("account_credited");
  expect(csv).toContain("2.0000000");
});
