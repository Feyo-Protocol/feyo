import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { prepareClaim, signReviewedClaim, saveClaimAttempt, resolveClaimAttempt } from "../src/lib/stellar/claim-attempt";
import { parseClaimableBalance } from "../src/lib/stellar/claimable-balances";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import type { WalletProvider } from "../src/wallet/types";

const key = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 17));
const source = key.publicKey();
const sponsor = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 19)).publicKey();
const id = "00000000" + "ab".repeat(32);
const now = () => new Date("2026-12-18T10:00:00Z");
const row = { id, sponsor, asset: "native", amount: "2.0000000", claimants: [{ destination: source, predicate: { unconditional: true } }] };
const account = { account_id: source, sequence: "1000", subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  thresholds: { med_threshold: 1 }, signers: [{ type: "ed25519_public_key", key: source, weight: 1 }],
  balances: [{ asset_type: "native", balance: "50.0000000", selling_liabilities: "0.0000000" }] };
function fixtures(claim = row, sourceAccount = account): typeof fetch {
  return (async (url: string) => {
    const path = new URL(url).pathname;
    const body = path.startsWith("/claimable_balances/") ? claim : path === "/fee_stats" ? { last_ledger_base_fee: "100", fee_charged: { p70: "100" } } :
      path === "/ledgers" ? { _embedded: { records: [{ base_reserve_in_stroops: 5000000 }] } } : sourceAccount;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
}
const provider = (change: "none" | "source" | "operation" | "id" | "decline" = "none"): WalletProvider => ({
  isConnected: async () => ({ isConnected: true }), requestAccess: async () => ({ address: source }),
  getAddress: async () => ({ address: source }), getNetwork: async () => ({ network: "TESTNET", networkPassphrase: STELLAR_TESTNET_PASSPHRASE }),
  signTransaction: async (xdr) => {
    if (change === "decline") return { signedTxXdr: "", signerAddress: source, error: { code: -4, message: "declined" } };
    const tx = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE) as Transaction;
    const changed = change === "none" ? tx : new TransactionBuilder(new Account(change === "source" ? sponsor : source, "1000"), { fee: "100", networkPassphrase: STELLAR_TESTNET_PASSPHRASE, timebounds: tx.timeBounds })
      .addOperation(change === "operation" ? Operation.payment({ destination: sponsor, asset: Asset.native(), amount: "1" }) : Operation.claimClaimableBalance({ balanceId: change === "id" ? "00000000" + "bc".repeat(32) : id })).build();
    changed.sign(key);
    return { signedTxXdr: changed.toXDR(), signerAddress: source };
  },
});
test("claim review creates one bounded unsigned operation and signs only exact envelope", async () => {
  const options = { fetchImpl: fixtures(), now };
  const result = await prepareClaim(source, parseClaimableBalance(row, source)!, options);
  assert.ok(result.ok, result.ok ? "" : result.message);
  const preview = result.value;
  const tx = TransactionBuilder.fromXDR(preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE) as Transaction;
  assert.equal(tx.operations.length, 1);
  assert.equal(tx.operations[0].type, "claimClaimableBalance");
  assert.equal(tx.signatures.length, 0);
  assert.equal((await signReviewedClaim(preview, provider(), async () => true, false, options)).ok, false);
  assert.equal((await signReviewedClaim(preview, provider(), async () => true, true, options)).ok, true);
  for (const change of ["id", "operation", "source", "decline"] as const) {
    assert.equal((await signReviewedClaim(preview, provider(change), async () => true, true, options)).ok, false, change);
  }
  assert.equal((await signReviewedClaim(preview, provider(), async () => false, true, options)).ok, false);
});
test("claim refuses insufficient XLM, missing exact trustline, expired predicate or changed amount", async () => {
  const parsed = parseClaimableBalance(row, source)!;
  assert.equal((await prepareClaim(source, parsed, { now, fetchImpl: fixtures(row, { ...account, balances: [{ ...account.balances[0], balance: "1.0000000" }] }) })).ok, false);
  const issued = { ...row, asset: "FEYO:" + sponsor };
  assert.equal((await prepareClaim(source, parseClaimableBalance(issued, source)!, { now, fetchImpl: fixtures(issued) })).ok, false);
  const expired = { ...row, claimants: [{ destination: source, predicate: { abs_before_epoch: "1" } }] };
  assert.equal((await prepareClaim(source, parseClaimableBalance(expired, source)!, { now, fetchImpl: fixtures(expired as unknown as typeof row) })).ok, false);
  assert.equal((await prepareClaim(source, parsed, { now, fetchImpl: fixtures({ ...row, amount: "3.0000000" }) })).ok, false);
});


test("an unresolved batch blocks claim persistence and broadcast through the shared account lock", async () => {
  const previous = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (name: string, _options: unknown, work: () => unknown) => {
    assert.equal(name, "feyo:testnet:submit:" + source); return work();
  } } });
  try {
    const options = { now: () => new Date(), fetchImpl: fixtures() };
    const prepared = await prepareClaim(source, parseClaimableBalance(row, source)!, options); assert.ok(prepared.ok);
    const signed = await signReviewedClaim(prepared.value, provider(), async () => true, true, options); assert.ok(signed.ok);
    const entries = new Map<string, string>();
    const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); }, removeItem: (key: string) => { entries.delete(key); } };
    const saved = await saveClaimAttempt(storage, prepared.value, signed.value); assert.ok(saved.ok);
    entries.set("feyo.testnet.payment-attempt.v4." + source, "unresolved-batch");
    let posts = 0;
    const outcome = await resolveClaimAttempt(storage, source, true, async () => true, { ...options, fetchImpl: async (input, init) => {
      if (init?.method === "POST") posts++;
      return String(input).includes("/transactions/") ? new Response("{}", { status: 404 }) : fixtures()(input, init);
    } });
    assert.equal(outcome.ok, false); assert.equal(posts, 0);
    entries.delete("feyo.testnet.payment-attempt.v4." + source);
    entries.set("feyo.testnet.network-epoch.v1", JSON.stringify({ version: 1, networkPassphrase: "Test SDF Network ; September 2015", highestLedger: 1, observedAt: "2100-01-01T00:00:00Z", resetDetectedAt: "2100-01-01T00:00:00Z" }));
    const preReset = await resolveClaimAttempt(storage, source, true, async () => true, { ...options, fetchImpl: async (input, init) => {
      if (init?.method === "POST") posts++;
      return String(input).includes("/transactions/") ? new Response("{}", { status: 404 }) : fixtures()(input, init);
    } });
    assert.equal(preReset.ok, false); assert.match(preReset.ok ? "" : preReset.message, /before the reset/); assert.equal(posts, 0);
    entries.set("feyo.testnet.payment-attempt.v4." + source, "unresolved-batch");
    entries.delete("feyo.testnet.claim-attempt.v1." + source);
    assert.equal((await saveClaimAttempt(storage, prepared.value, signed.value)).ok, false);
  } finally { if (previous) Object.defineProperty(navigator, "locks", previous); else Reflect.deleteProperty(navigator, "locks"); }
});
