import { expect, test } from "@playwright/test";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";

const senderKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 41));
const recipientKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 42));
const SOURCE = senderKey.publicKey();
const RECIPIENT = recipientKey.publicKey();
const PASSPHRASE = "Test SDF Network ; September 2015";
const CREATED_BALANCE_ID = "00000000" + "aa".repeat(32);
const READY_BALANCE_ID = "00000000" + "bb".repeat(32);
const CLAIMED_BALANCE_ID = "00000000" + "cc".repeat(32);

test("sending, waiting, claimed, and taking back a refundable payment with mocked Horizon & Freighter", async ({ page }) => {
  const nowSec = Math.floor(Date.now() / 1000);
  const pastDeadline = String(nowSec - 120);
  const futureDeadline = String(nowSec + 3600);

  const state = {
    createdSubmitted: false,
    createdTxHash: "",
    createdEnvelope: "",
    createdDeadline: futureDeadline,
    reclaimSubmitted: false,
    reclaimTxHash: "",
    reclaimEnvelope: "",
    readyClaimedBySender: false,
  };

  await page.exposeFunction("__signRefundable", (xdr) => {
    const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE);
    tx.sign(senderKey);
    return tx.toXDR();
  });

  await page.addInitScript(
    ({ source, recipient, passphrase, claimedId, pastDeadline }) => {
      // Seed one previously sent refundable payment that has already been claimed by recipient
      localStorage.setItem(
        `feyo.testnet.refundable-sent.v1.${source}`,
        JSON.stringify([
          {
            balanceId: claimedId,
            transactionHash: "e".repeat(64),
            sponsor: source,
            recipient,
            asset: { type: "native", code: "XLM" },
            amount: "3",
            deadlineEpoch: pastDeadline,
            createdAt: "2026-12-19T10:00:00Z",
          },
        ]),
      );
      window.freighter = true;
      window.addEventListener("message", async (event) => {
        const request = event.data;
        if (event.source !== window || request?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
        let response = {};
        if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(request.type)) {
          response = { publicKey: source };
        } else if (request.type === "REQUEST_CONNECTION_STATUS") {
          response = { isConnected: true };
        } else if (request.type === "REQUEST_ALLOWED_STATUS") {
          response = { isAllowed: true };
        } else if (request.type === "REQUEST_NETWORK_DETAILS") {
          response = {
            networkDetails: {
              network: "TESTNET",
              networkUrl: "https://horizon-testnet.stellar.org",
              networkPassphrase: passphrase,
            },
          };
        } else if (request.type === "SUBMIT_TRANSACTION") {
          response = {
            signedTransaction: await window.__signRefundable(request.transactionXdr),
            signerAddress: source,
          };
        }
        window.postMessage(
          { source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: request.messageId, ...response },
          window.location.origin,
        );
      });
    },
    { source: SOURCE, recipient: RECIPIENT, passphrase: PASSPHRASE, claimedId: CLAIMED_BALANCE_ID, pastDeadline },
  );

  await page.route("https://horizon-testnet.stellar.org/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;

    if (req.method() === "POST" && path === "/transactions") {
      const envelope = new URLSearchParams(req.postData()).get("tx");
      const decoded = TransactionBuilder.fromXDR(envelope, PASSPHRASE);
      const hash = Buffer.from(decoded.hash()).toString("hex");
      const op = decoded.operations[0];
      if (op.type === "createClaimableBalance") {
        state.createdSubmitted = true;
        state.createdTxHash = hash;
        state.createdEnvelope = envelope;
        const recipientClaimant = op.claimants.find((c) => c.destination === RECIPIENT);
        state.createdDeadline = String(recipientClaimant.predicate.absBefore);
      } else if (op.type === "claimClaimableBalance") {
        state.reclaimSubmitted = true;
        state.reclaimTxHash = hash;
        state.reclaimEnvelope = envelope;
        state.readyClaimedBySender = true;
      }
      await route.fulfill({ json: { hash } });
      return;
    }

    if (path === `/accounts/${SOURCE}`) {
      await route.fulfill({
        json: {
          account_id: SOURCE,
          sequence: state.createdSubmitted ? "101" : "100",
          subentry_count: 0,
          num_sponsoring: 0,
          num_sponsored: 0,
          signers: [{ key: SOURCE, type: "ed25519_public_key", weight: 1 }],
          thresholds: { med_threshold: 1 },
          balances: [{ asset_type: "native", balance: "50.0000000", selling_liabilities: "0.0000000" }],
        },
      });
      return;
    }

    if (path === "/fee_stats") {
      await route.fulfill({ json: { last_ledger_base_fee: "100", fee_charged: { p70: "100" } } });
      return;
    }

    if (path === "/ledgers") {
      await route.fulfill({
        json: {
          _embedded: {
            records: [
              { sequence: 90000, base_reserve_in_stroops: 5_000_000, closed_at: new Date().toISOString() },
            ],
          },
        },
      });
      return;
    }

    if (path === `/transactions/${state.createdTxHash}` && state.createdSubmitted) {
      await route.fulfill({
        json: {
          hash: state.createdTxHash,
          ledger: 90001,
          successful: true,
          envelope_xdr: state.createdEnvelope,
        },
      });
      return;
    }

    if (path === `/transactions/${state.createdTxHash}/effects` && state.createdSubmitted) {
      await route.fulfill({
        json: {
          _embedded: {
            records: [{ type: "claimable_balance_created", balance_id: CREATED_BALANCE_ID }],
          },
        },
      });
      return;
    }

    if (path === `/transactions/${state.reclaimTxHash}` && state.reclaimSubmitted) {
      await route.fulfill({
        json: {
          hash: state.reclaimTxHash,
          ledger: 90002,
          successful: true,
          envelope_xdr: state.reclaimEnvelope,
        },
      });
      return;
    }

    const readyRecord = {
      id: READY_BALANCE_ID,
      paging_token: `200-${READY_BALANCE_ID}`,
      sponsor: SOURCE,
      asset: "native",
      amount: "4.0000000",
      created_at: "2026-12-19T10:00:00Z",
      claimants: [
        { destination: RECIPIENT, predicate: { abs_before_epoch: pastDeadline } },
        { destination: SOURCE, predicate: { not: { abs_before_epoch: pastDeadline } } },
      ],
    };

    const waitingRecord = {
      id: CREATED_BALANCE_ID,
      paging_token: `201-${CREATED_BALANCE_ID}`,
      sponsor: SOURCE,
      asset: "native",
      amount: "6.0000000",
      created_at: new Date().toISOString(),
      claimants: [
        { destination: RECIPIENT, predicate: { abs_before_epoch: state.createdDeadline } },
        { destination: SOURCE, predicate: { not: { abs_before_epoch: state.createdDeadline } } },
      ],
    };

    if (path === "/claimable_balances") {
      const records = [];
      if (state.createdSubmitted) records.push(waitingRecord);
      if (!state.readyClaimedBySender) records.push(readyRecord);
      await route.fulfill({ json: { _embedded: { records } } });
      return;
    }

    if (path === `/claimable_balances/${READY_BALANCE_ID}` && !state.readyClaimedBySender) {
      await route.fulfill({ json: readyRecord });
      return;
    }

    await route.fulfill({ status: 404, json: {} });
  });

  await page.goto("/app");
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByTestId("wallet-public-address")).toHaveText(SOURCE);

  await page.getByRole("button", { name: "Open refundable payments", exact: true }).click();
  const panel = page.getByTestId("refundable-payments-panel");
  await expect(panel).toBeVisible();

  // 1. Send a refundable payment -> verify locked reserve + transaction inspector shown before signing
  await panel.locator("#refundable-recipient").fill(RECIPIENT);
  await panel.locator("#refundable-amount").fill("6");
  await panel.getByRole("button", { name: "Review refundable payment" }).click();
  await expect(panel.getByTestId("refundable-preview")).toBeVisible();
  await expect(panel.getByTestId("refundable-locked-reserve")).toContainText("1 XLM");
  await expect(panel.getByTestId("refundable-inspector")).toContainText("can claim before");
  await expect(panel.getByTestId("refundable-inspector")).toContainText("not before");

  await panel.getByRole("checkbox").check();
  await panel.getByRole("button", { name: "Confirm refundable review" }).click();
  await panel.getByRole("button", { name: "Sign refundable payment in Freighter" }).click();
  await expect(panel.getByTestId("refundable-saved-attempt")).toBeVisible();
  await panel.getByRole("button", { name: "Submit refundable payment" }).click();
  await expect(panel.getByTestId("refundable-saved-attempt")).toContainText("Confirmed on Testnet");
  await panel.getByRole("button", { name: "Clear resolved attempt" }).click();

  // 2. My sent refundable payments shows waiting, claimed, and ready to take back
  const list = panel.getByTestId("sent-refundable-list");
  await expect(list.locator('[data-status="waiting"]')).toBeVisible();
  await expect(list.locator('[data-status="claimed"]')).toBeVisible();
  await expect(list.locator('[data-status="ready_to_take_back"]')).toBeVisible();

  // 3. Trying to take back the waiting payment before deadline is refused with a clear reason
  await list.locator('[data-status="waiting"]').getByRole("button", { name: "Take back" }).click();
  await expect(list.locator('[data-status="waiting"]').getByRole("alert")).toContainText("Cannot take back before");

  // 4. Taking back the past-deadline payment uses the #91 claim flow
  await list.locator('[data-status="ready_to_take_back"]').getByRole("button", { name: "Take back" }).click();
  await expect(panel.getByTestId("take-back-review")).toBeVisible();
  await panel.getByTestId("take-back-review").getByRole("checkbox").check();
  await panel.getByRole("button", { name: "Sign take-back in Freighter" }).click();
  await expect(panel.getByTestId("take-back-saved")).toBeVisible();
  await panel.getByRole("button", { name: "Submit take-back" }).click();
  await expect(list).toContainText("Take-back confirmed on Testnet");
});
