import assert from "node:assert/strict";
import type { Result } from "../src/lib/result";
import { test } from "node:test";
import { createChatLimiter, createWatchManager, describeVerification, handleMessage, looksLikeSecret, WATCHES_PER_CHAT, type BotDeps } from "../packages/telegram-bot/bot";
import { runBot } from "../packages/telegram-bot/poller";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import type { IncomingPayment, IncomingPaymentPage, IncomingPaymentsError } from "../src/lib/stellar/incoming-payments";
import {
  verifyTestnetPayment,
  type TestnetHorizonVerificationClient,
  type TestnetPaymentVerificationResult,
} from "../src/lib/stellar/payment-verification";

// Synthetic Testnet public keys and a fake Telegram server; no real token or network.
const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const HASH = "ab".repeat(32);
const NOTICE = "Stellar Testnet, no real value.";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const horizon: TestnetHorizonVerificationClient = {
  horizonUrl: STELLAR_TESTNET_HORIZON_URL,
  networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  getTransaction: async () => json({ hash: HASH, ledger: 123456, successful: true, created_at: "2026-11-20T10:00:00Z", source_account: SOURCE, operation_count: 1 }),
  getOperations: async () => json({ _embedded: { records: [{ id: "123456789", transaction_hash: HASH, transaction_successful: true, source_account: SOURCE, type: "payment", from: SOURCE, to: DESTINATION, amount: "12.5000000", asset_type: "native" }] } }),
};
const link = (amount: string) => `Please check https://example.test/app/receipt#v=1&hash=${HASH}&source=${SOURCE}&destination=${DESTINATION}&amount=${amount}&asset=native`;

function deps(overrides: Partial<BotDeps> = {}): BotDeps {
  return {
    verify: (expected) => verifyTestnetPayment(expected, { client: horizon, now: () => new Date("2026-11-20T10:01:00.000Z") }),
    readBalances: async () => ({ ok: true, value: { address: SOURCE, network: "testnet", omittedPoolShares: 0, balances: [{ kind: "native", assetType: "native", code: "XLM", balance: "10.0000000" }] } }),
    limiter: createChatLimiter(),
    ...overrides,
  };
}

test("every verifier result has its own clear answer and only verified says VERIFIED", () => {
  const results: TestnetPaymentVerificationResult[] = [
    { status: "not_found", network: "testnet", transactionHash: HASH, message: "x" },
    { status: "failed", network: "testnet", transactionHash: HASH, ledger: 1, message: "x" },
    { status: "mismatched", network: "testnet", transactionHash: HASH, ledger: 1, mismatches: ["amount"], paymentOperationCount: 1, message: "x" },
    { status: "invalid_request", network: "testnet", issues: ["x"], message: "x" },
    { status: "unavailable", network: "testnet", stage: "transaction", message: "x" },
    { status: "malformed", network: "testnet", transactionHash: HASH, stage: "operations", details: "x", message: "x" },
  ];
  const answers = results.map(describeVerification);
  assert.equal(new Set(answers).size, results.length);
  for (const answer of answers) {
    assert.ok(answer.endsWith(NOTICE));
    assert.ok(!answer.includes("VERIFIED"));
  }
  assert.match(answers[0], /not proof of payment/);
  assert.match(answers[4], /does not mean paid or unpaid/);
});

test("an exact receipt link is verified and a changed link never is", async () => {
  const exact = await handleMessage(`/verify ${link("12.5000000")}`, 1, deps());
  assert.match(exact, /^VERIFIED/);
  assert.ok(exact.endsWith(NOTICE));

  const changed = await handleMessage(`/verify ${link("13.0000000")}`, 1, deps());
  assert.ok(!changed.includes("VERIFIED"));
  assert.match(changed, /DOES NOT MATCH/);
});

test("a message that looks like a secret is not processed", async () => {
  let called = false;
  const spy = deps({ verify: async () => { called = true; throw new Error("must not run"); } });
  const secretKey = "S" + "A".repeat(55);
  const phrase = "abandon ability able about above absent absorb abstract absurd abuse access accident";
  assert.ok(looksLikeSecret(secretKey));
  assert.ok(looksLikeSecret(phrase));
  for (const text of [`/verify ${secretKey}`, phrase, `/verify ${phrase}`]) {
    const answer = await handleMessage(text, 1, spy);
    assert.match(answer, /secret key or recovery phrase/);
    assert.ok(!answer.includes(secretKey));
  }
  assert.equal(called, false);
});

test("commands, balances and limits answer clearly", async () => {
  assert.ok((await handleMessage("/start", 1, deps())).endsWith(NOTICE));
  assert.match(await handleMessage(`/balance ${SOURCE}`, 1, deps()), /XLM: 10\.0000000/);
  assert.match(await handleMessage("/balance nope", 1, deps()), /starts with G/);
  assert.match(await handleMessage("/verify hello", 1, deps()), /NOT CHECKED/);
  const limited = deps({ limiter: createChatLimiter(() => 0, 1) });
  await handleMessage("/verify hello", 7, limited);
  assert.match(await handleMessage("/verify hello", 7, limited), /Too many checks/);
});

test("request creates native and exact issued Testnet links with helpful errors", async () => {
  const native = await handleMessage(`/request ${DESTINATION} 12.5000000 XLM`, 1, deps());
  assert.match(native, /Amount: 12\.5/);
  assert.match(native, /Asset: XLM \(native\)/);
  assert.match(native, /#v=1&network=testnet&asset=XLM&to=/);

  const issued = await handleMessage(`/request ${DESTINATION} 2.0000000 USDC:${SOURCE}`, 1, deps());
  assert.match(issued, new RegExp(`Asset: USDC \\(issuer ${SOURCE}\\)`));
  assert.match(issued, /#v=2&network=testnet&code=USDC&issuer=/);

  assert.match(await handleMessage("/request nope 1", 1, deps()), /Enter a valid recipient/);
  assert.match(await handleMessage(`/request ${DESTINATION} nope`, 1, deps()), /amount|Invalid/i);
  assert.match(await handleMessage(`/request ${DESTINATION} 1 UNKNOWN`, 1, deps()), /CODE:ISSUER|CODE ISSUER/);
});

/** One fake Horizon, one controlled timer and synthetic payments; no live network. */
test("shared watches exclude old payments, dedupe per chat and enforce limits", async () => {
  const leftOut = { outgoing: 0, path_payment: 0, create_account: 0, failed: 0, other: 0, malformed: 0 };
  const pay = (id: number): IncomingPayment => ({
    operationId: String(id), pagingToken: String(id), transactionHash: String(id).padStart(64, "a"),
    from: SOURCE, to: DESTINATION, amount: "1.0000000", asset: { type: "native", code: "XLM" }, createdAt: "2026-12-18T10:00:00Z",
  });
  const page = (ids: number[]): Result<IncomingPaymentPage, IncomingPaymentsError> => ({ ok: true, value: { payments: ids.map(pay), leftOut, nextCursor: null } });

  let pending: (() => void) | undefined;
  const replies = [page([5]), page([5]), page([6, 5]), page([6, 5])];
  const calls: Array<string | undefined> = [];
  const read = async (_address: string, cursor?: string) => { calls.push(cursor); return replies.shift() ?? ({ ok: false as const, error: { code: "unavailable" as const, message: "offline" } }); };
  const announced: Array<[number, string]> = [];
  const manager = createWatchManager({
    read,
    schedule: (callback) => { pending = callback; return callback; },
    cancel: () => { pending = undefined; },
    intervalMs: 1_000,
  });
  manager.setNotifier((chatId, payment) => { announced.push([chatId, payment.operationId]); });

  assert.ok((await manager.watch(1, DESTINATION)).ok);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await (await manager.watch(2, DESTINATION));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(announced, []);

  pending?.(); await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(announced, [[1, "6"], [2, "6"]]);
  pending?.(); await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(announced, [[1, "6"], [2, "6"]], "no duplicate payment announcement");

  for (let i = 1; i <= WATCHES_PER_CHAT; i += 1) {
    const address = `G${i}`.padEnd(56, "A");
    await manager.watch(99, address);
  }
  const overChat = await manager.watch(99, `GOVER`.padEnd(56, "B"));
  assert.equal(overChat.ok, false);
  assert.match(overChat.ok ? "" : overChat.message, /at most/);
});

test("watch and unwatch commands are memory-only and explain restart behavior", async () => {
  const watcher = createWatchManager({
    read: async () => ({ ok: true, value: { payments: [], leftOut: { outgoing: 0, path_payment: 0, create_account: 0, failed: 0, other: 0, malformed: 0 }, nextCursor: null } }),
  });
  const watching = deps({ watches: watcher });
  assert.match(await handleMessage(`/watch ${DESTINATION}`, 3, watching), /Existing payments are excluded/);
  assert.match(await handleMessage("/unwatch", 3, watching), /Stopped watching all addresses/);
  assert.match(await handleMessage("/watch nope", 3, watching), /public G-address/);
});

test("the poller survives a Telegram outage without repeating an answer", async () => {
  const controller = new AbortController();
  const sent: string[] = [];
  const offsets: number[] = [];
  let polls = 0;
  const fakeTelegram: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body));
    if (url.endsWith("/getUpdates")) {
      polls += 1;
      offsets.push(body.offset);
      if (polls === 1) throw new Error("outage");
      if (polls === 2) return json({ ok: true, result: [{ update_id: 41, message: { chat: { id: 5 }, text: "/help" } }] });
      controller.abort();
      return json({ ok: true, result: [] });
    }
    sent.push(body.text);
    return json({ ok: true });
  };
  await runBot({ token: "test-token", deps: deps(), signal: controller.signal, fetchImpl: fakeTelegram, sleep: async () => undefined });
  assert.equal(sent.length, 1);
  assert.ok(sent[0].endsWith(NOTICE));
  assert.deepEqual(offsets, [0, 0, 42]);
});
