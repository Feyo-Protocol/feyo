import assert from "node:assert/strict";
import { test } from "node:test";
import { webcrypto } from "node:crypto";
import { calculateInvoiceTotal, invoiceFragment, parseInvoiceFragment, type Invoice } from "../src/lib/payments/invoice";
import { donationFragment, parseDonationFragment, donationPaymentPath, type Donation } from "../src/lib/payments/donation";

if (!globalThis.crypto) Object.defineProperty(globalThis, "crypto", { value: webcrypto });
const account = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const item = { description: "Design", quantity: "0.5", price: "0.0000001" };
const invoice: Invoice = { version: 1, seller: "Shop", customer: "Client", number: "1", due: "2026-12-30", recipient: account, items: [item], total: "0.0000001" };

test("invoice rounds half a stroop up and checks line and link bounds", async () => {
  assert.equal(calculateInvoiceTotal([item]), "0.0000001");
  assert.equal(calculateInvoiceTotal(Array.from({ length: 20 }, () => item)), "0.000002");
  assert.throws(() => calculateInvoiceTotal(Array.from({ length: 21 }, () => item)));
  const fragment = await invoiceFragment(invoice);
  assert.deepEqual(await parseInvoiceFragment(fragment), invoice);
  await assert.rejects(parseInvoiceFragment(fragment.replace("Shop", "Other")));
  await assert.rejects(parseInvoiceFragment("#invoice=" + "a".repeat(13000)));
  await assert.rejects(invoiceFragment({ ...invoice, total: "1" }));
});

test("donations keep recipient and exact asset in the request", () => {
  const donation: Donation = { v: 1, recipient: account, title: "Support", asset: "XLM", suggestions: ["1", "2"], start: "2026-12-01", goal: "100" };
  assert.deepEqual(parseDonationFragment(donationFragment(donation)), donation);
  assert.match(donationPaymentPath(donation, "1.0000001"), /^\/app\/requests#/);
  assert.throws(() => parseDonationFragment("#donation=%"));
  assert.throws(() => donationPaymentPath(donation, "0"));
  assert.throws(() => donationFragment({ ...donation, suggestions: ["1", "2", "3", "4", "5"] }));
});
