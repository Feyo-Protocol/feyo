import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionDraftList, formatDraftCreatedAt } from "../src/components/payment/SessionDraftList";
import {
  MAX_SESSION_DRAFTS,
  addDraft,
  clearDrafts,
  draftScopeKey,
  draftsForScope,
  emptyDraftList,
  removeDraft,
  selectDraft,
  selectedDraft,
  type SessionDraftList as DraftList,
} from "../src/lib/payments/drafts";
import { createPaymentIntent, createPaymentIntentId, type CreatePaymentIntentInput, type PaymentIntent } from "../src/lib/payments/intent";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";

const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const OTHER_ACCOUNT = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";
const RECIPIENT = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const ISSUER = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";

const scope = draftScopeKey({ status: "connected", address: ACCOUNT, networkPassphrase: STELLAR_TESTNET_PASSPHRASE });

function intent(overrides: Partial<CreatePaymentIntentInput> = {}): PaymentIntent {
  const result = createPaymentIntent({
    intentId: createPaymentIntentId(),
    idempotencyKey: `idem_${createPaymentIntentId().slice(3)}`,
    destination: RECIPIENT,
    amount: "1.8700001",
    asset: { type: "native", code: "XLM" },
    network: "testnet",
    createdAt: "2026-11-30T09:15:42.000Z",
    ...overrides,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.intent;
}

function add(list: DraftList, draft: PaymentIntent, key = scope): DraftList {
  const result = addDraft(list, key, draft);
  assert.equal(result.ok, true);
  return result.list;
}

test("two valid drafts are two distinct entries with unique intent ids", () => {
  const first = intent();
  const second = intent({ amount: "250.0000001", asset: { type: "issued", code: "USDC", issuer: ISSUER } });
  const list = add(add(emptyDraftList(scope), first), second);

  assert.equal(list.drafts.length, 2);
  assert.notEqual(list.drafts[0].intentId, list.drafts[1].intentId);
  assert.equal(list.selectedId, second.intentId, "the newest draft is selected");
  // Exact decimals and issuer identity are kept from the validated intent.
  assert.equal(list.drafts[1].amount.value, "250.0000001");
  assert.equal(list.drafts[1].amount.minorUnits, BigInt("2500000001"));
  assert.deepEqual(list.drafts[1].asset, { type: "issued", code: "USDC", issuer: ISSUER });
});

test("the same intent cannot be added twice", () => {
  const draft = intent();
  const result = addDraft(add(emptyDraftList(scope), draft), scope, draft);
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, "duplicate_intent");
  assert.equal(result.list.drafts.length, 1);
});

test("clearing one draft leaves the other untouched; clear all resets the list", () => {
  const first = intent();
  const second = intent({ amount: "3" });
  const list = add(add(emptyDraftList(scope), first), second);
  const before = structuredClone(list.drafts[0]);

  const afterOne = removeDraft(list, scope, second.intentId);
  assert.deepEqual(afterOne.drafts, [first]);
  assert.deepEqual(afterOne.drafts[0], before, "the remaining draft is not modified");
  assert.equal(afterOne.selectedId, first.intentId, "selection moves to a remaining draft");
  assert.equal(list.drafts.length, 2, "the previous list is not mutated");

  assert.deepEqual(clearDrafts(scope), emptyDraftList(scope));
  assert.equal(selectedDraft(clearDrafts(scope)), undefined);
});

test("selecting a draft changes only the selection", () => {
  const first = intent();
  const second = intent({ amount: "3" });
  const list = add(add(emptyDraftList(scope), first), second);
  const selected = selectDraft(list, scope, first.intentId);
  assert.equal(selectedDraft(selected)?.intentId, first.intentId);
  assert.deepEqual(selected.drafts, list.drafts);
  assert.equal(selectDraft(list, scope, "pi_unknownintent").selectedId, second.intentId);
});

test("another account, network or a disconnect never sees the previous account's drafts", () => {
  const list = add(emptyDraftList(scope), intent());
  const otherAccount = draftScopeKey({ status: "connected", address: OTHER_ACCOUNT, networkPassphrase: STELLAR_TESTNET_PASSPHRASE });
  const otherNetwork = draftScopeKey({ status: "connected", address: ACCOUNT, networkPassphrase: MAINNET_PASSPHRASE });
  const disconnected = draftScopeKey({ status: "idle", address: ACCOUNT, networkPassphrase: STELLAR_TESTNET_PASSPHRASE });

  for (const key of [otherAccount, otherNetwork, disconnected]) {
    assert.notEqual(key, scope);
    assert.deepEqual(draftsForScope(list, key).drafts, []);
    assert.deepEqual(removeDraft(list, key, list.drafts[0].intentId).drafts, []);
    // Adding under a new scope starts a fresh list instead of appending.
    assert.equal(add(list, intent(), key).drafts.length, 1);
  }
  assert.equal(draftsForScope(list, scope).drafts.length, 1);
});

test("only unsettled Testnet drafts are accepted, and the list is capped", () => {
  const submitted = { ...intent(), status: "submitted" } as PaymentIntent;
  const rejected = addDraft(emptyDraftList(scope), scope, submitted);
  assert.equal(rejected.ok === false && rejected.reason, "not_a_draft");

  let list = emptyDraftList(scope);
  for (let i = 0; i < MAX_SESSION_DRAFTS; i += 1) list = add(list, intent());
  const full = addDraft(list, scope, intent());
  assert.equal(full.ok === false && full.reason, "limit_reached");
  assert.equal(full.list.drafts.length, MAX_SESSION_DRAFTS, "no draft is evicted silently");
});

test("renders each draft's exact details as a local, unsent draft", () => {
  const native = intent();
  const issued = intent({ amount: "0.0000001", asset: { type: "issued", code: "USDC", issuer: ISSUER } });
  const html = renderToStaticMarkup(
    <SessionDraftList drafts={[native, issued]} selectedId={issued.intentId} onSelect={() => {}} onClear={() => {}} onClearAll={() => {}} feedback="0.0000001 USDC draft created and selected." />
  );

  assert.equal(html.match(/Local draft · Not sent/g)?.length, 2);
  assert.match(html, /1\.8700001 XLM/);
  assert.match(html, /0\.0000001 USDC/);
  assert.match(html, new RegExp(ISSUER), "the full issuer is shown");
  assert.match(html, new RegExp(RECIPIENT));
  assert.match(html, /<time dateTime="2026-11-30T09:15:42.000Z">2026-11-30 09:15:42 UTC<\/time>/);
  assert.match(html, new RegExp(native.intentId));
  assert.match(html, /aria-pressed="true"[^>]*>Selected</);
  assert.match(html, /aria-label="Clear draft 1.8700001 XLM to /);
  assert.match(html, /Clear all/);
  assert.match(html, /role="status" aria-live="polite">0.0000001 USDC draft created and selected.</);
});

test("a draft never renders a submitted or verified state, explorer link or hash", () => {
  const draft = intent();
  const html = renderToStaticMarkup(
    <SessionDraftList drafts={[draft]} selectedId={draft.intentId} onSelect={() => {}} onClear={() => {}} onClearAll={() => {}} />
  );
  // Status labels are capitalised; the lowercase disclaimer "not submitted" is expected.
  assert.doesNotMatch(html, /\b(Submitted|Verified|Confirmed|Confirming)\b/);
  assert.doesNotMatch(html, /<a\s|explorer|stellar\.expert/i);
  assert.doesNotMatch(html, /\b[a-f0-9]{64}\b/i, "no transaction hash");
});

test("an empty session explains that nothing is stored", () => {
  const html = renderToStaticMarkup(
    <SessionDraftList drafts={[]} selectedId={null} onSelect={() => {}} onClear={() => {}} onClearAll={() => {}} />
  );
  assert.match(html, /No local drafts in this session/);
  assert.doesNotMatch(html, /Clear all/);
  assert.equal(formatDraftCreatedAt("2026-01-02T03:04:05.000Z"), "2026-01-02 03:04:05 UTC");
});
