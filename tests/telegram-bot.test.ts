import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatLimiter, describeVerification, handleMessage, looksLikeSecret, type BotDeps } from "../packages/telegram-bot/bot";
import { runBot } from "../packages/telegram-bot/poller";
import { createPaymentAlertWatcher, formatIncomingPaymentAlert } from "../packages/telegram-bot/watcher";
import { parsePaymentRequestFragment } from "../src/lib/payments/request";
import { fetchIncomingPayments, type IncomingPayment } from "../src/lib/stellar/incoming-payments";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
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

const ISSUER = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const THIRD_ACCOUNT = "GB6NVEN5HSUBKMYCE5ZOWSK5K23TBWRUQLZY3KNMXUZ3AQ2ESC4MY4AQ";

function horizonPaymentRecord(
  id: string,
  amount: string,
  to = DESTINATION,
  asset: { type: "native" } | { type: "issued"; code: string; issuer: string } = { type: "native" },
) {
  return {
    id,
    paging_token: id,
    transaction_hash: HASH,
    transaction_successful: true,
    type: "payment",
    from: SOURCE,
    to,
    amount,
    created_at: "2026-12-20T08:00:00Z",
    ...(asset.type === "native"
      ? { asset_type: "native" }
      : { asset_type: asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12", asset_code: asset.code, asset_issuer: asset.issuer }),
  };
}

test("/request builds valid native XLM and issued-asset Feyo links and rejects bad inputs", async () => {
  const botDeps = deps({ appOrigin: "https://feyo.example.test" });

  const nativeReply = await handleMessage(`/request ${DESTINATION} 12.50`, 10, botDeps);
  assert.ok(nativeReply.endsWith(NOTICE));
  assert.match(nativeReply, /Amount: 12\.5/);
  assert.match(nativeReply, /Asset: XLM \(native\)/);
  const nativeFrag = /#\S+/.exec(nativeReply)?.[0];
  assert.ok(nativeFrag);
  const parsedNative = parsePaymentRequestFragment(nativeFrag);
  assert.equal(parsedNative.ok, true);
  if (parsedNative.ok) {
    assert.equal(parsedNative.request.destination, DESTINATION);
    assert.equal(parsedNative.request.amount, "12.5");
    assert.equal(parsedNative.request.asset, "XLM");
  }

  const issuedReply = await handleMessage(`/request ${DESTINATION} 25 USDC:${ISSUER}`, 10, botDeps);
  assert.match(issuedReply, /Asset: USDC \(issuer /);
  const issuedFrag = /#\S+/.exec(issuedReply)?.[0];
  assert.ok(issuedFrag);
  const parsedIssued = parsePaymentRequestFragment(issuedFrag);
  assert.equal(parsedIssued.ok, true);
  if (parsedIssued.ok) {
    assert.deepEqual(parsedIssued.request.asset, { code: "USDC", issuer: ISSUER });
    assert.equal(parsedIssued.request.amount, "25");
  }

  const spaceIssued = await handleMessage(`/request ${DESTINATION} 5 EURC ${ISSUER}`, 10, botDeps);
  assert.match(spaceIssued, /Asset: EURC \(issuer /);

  const badAmount = await handleMessage(`/request ${DESTINATION} -5`, 10, botDeps);
  assert.match(badAmount, /Could not create payment request/);
  assert.ok(!badAmount.includes("Link:"));

  const badAddr = await handleMessage(`/request not-an-address 10`, 10, botDeps);
  assert.match(badAddr, /Could not create payment request/);

  const badAsset = await handleMessage(`/request ${DESTINATION} 10 USDC`, 10, botDeps);
  assert.match(badAsset, /CODE:ISSUER/);
});

test("/watch skips pre-existing payments, shares one Horizon reader across chats, and says incoming payment seen", async () => {
  let clock = 1_000_000;
  let horizonReads = 0;
  let records = [horizonPaymentRecord("100", "5.0000000")];

  const fakeHorizonFetch: typeof fetch = async () => {
    horizonReads += 1;
    return json({ _embedded: { records } });
  };

  const watcher = createPaymentAlertWatcher({
    readIncomingPayments: (address, opts) => fetchIncomingPayments(address, { ...opts, fetchImpl: fakeHorizonFetch }),
    now: () => clock,
    baseIntervalMs: 30_000,
  });
  const botDeps = deps({ watcher });

  const r1 = await handleMessage(`/watch ${DESTINATION}`, 101, botDeps);
  assert.match(r1, /in memory only and stop if the bot restarts/i);
  assert.match(r1, /incoming payment seen/i);
  assert.ok(r1.endsWith(NOTICE));

  const r2 = await handleMessage(`/watch ${DESTINATION}`, 202, botDeps);
  assert.match(r2, /Watching/);
  assert.equal(watcher.watchedAddressCount(), 1);

  // Advance clock past baseIntervalMs with NO new payment -> old payment "100" must NEVER be announced.
  const sent: Array<{ chatId: number; text: string }> = [];
  clock += 30_000;
  horizonReads = 0;
  await watcher.pollDue(async (chatId, text) => {
    sent.push({ chatId, text });
    return true;
  });
  assert.equal(horizonReads, 1, "two chats watching one address share one Horizon reader");
  assert.equal(sent.length, 0, "payments before /watch began must not be announced");

  // New payment arrives: both chats receive it once via a single shared Horizon read.
  records = [horizonPaymentRecord("101", "7.2500000"), horizonPaymentRecord("100", "5.0000000")];
  clock += 30_000;
  horizonReads = 0;
  await watcher.pollDue(async (chatId, text) => {
    sent.push({ chatId, text });
    return true;
  });
  assert.equal(horizonReads, 1, "still one shared Horizon read for both chats");
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map((m) => m.chatId).sort(), [101, 202]);
  for (const msg of sent) {
    assert.match(msg.text, /^Incoming payment seen on Testnet:/);
    assert.ok(!/\bpaid\b/i.test(msg.text), "alert must never claim paid");
    assert.match(msg.text, /7\.2500000 XLM/);
    assert.ok(msg.text.endsWith(NOTICE));
  }

  // Next tick with same records produces zero duplicate alerts.
  clock += 30_000;
  const repeatSummary = await watcher.pollDue(async (chatId, text) => {
    sent.push({ chatId, text });
    return true;
  });
  assert.equal(repeatSummary.alertsSent, 0);
  assert.equal(sent.length, 2);

  // /unwatch removes only the requesting chat until the last subscriber leaves.
  const unwatch1 = await handleMessage(`/unwatch ${DESTINATION}`, 101, botDeps);
  assert.match(unwatch1, /Stopped watching/);
  assert.equal(watcher.watchedAddressCount(), 1);
  await handleMessage(`/unwatch all`, 202, botDeps);
  assert.equal(watcher.watchedAddressCount(), 0);
});

test("watcher backs off on HTTP 429 and delivers once per chat after Telegram and Horizon outages", async () => {
  let clock = 5_000_000;
  let mode: "ok" | "429" | "down" = "ok";
  let records = [horizonPaymentRecord("200", "1.0000000")];
  let reads = 0;

  const fakeHorizonFetch: typeof fetch = async () => {
    reads += 1;
    if (mode === "429") return json({ status: 429, title: "Rate Limit Exceeded" }, 429);
    if (mode === "down") return json({ status: 503 }, 503);
    return json({ _embedded: { records } });
  };

  const watcher = createPaymentAlertWatcher({
    readIncomingPayments: (address, opts) => fetchIncomingPayments(address, { ...opts, fetchImpl: fakeHorizonFetch }),
    now: () => clock,
    baseIntervalMs: 30_000,
    rateLimitMinBackoffMs: 60_000,
    maxBackoffMs: 600_000,
  });

  await watcher.watch(1, DESTINATION);
  await watcher.watch(2, DESTINATION);

  // Simulate HTTP 429 rate limit: watcher must back off >= 60s, and NOT poll at +30s.
  mode = "429";
  clock += 30_000;
  reads = 0;
  const s429 = await watcher.pollDue(async () => true);
  assert.equal(s429.errors, 1);
  assert.equal(watcher.nextPollAtFor(DESTINATION), clock + 60_000);

  clock += 30_000; // only 30s elapsed -> still backed off
  reads = 0;
  await watcher.pollDue(async () => true);
  assert.equal(reads, 0, "must wait during 429 backoff");

  // Second failure (503) increases backoff further (120s).
  mode = "down";
  clock += 30_000; // now at +60s
  await watcher.pollDue(async () => true);
  assert.equal(watcher.nextPollAtFor(DESTINATION), clock + 120_000);

  // Horizon recovers with two new payments; Telegram fails ONLY for chat 2 on first delivery attempt.
  mode = "ok";
  records = [
    horizonPaymentRecord("202", "3.0000000"),
    horizonPaymentRecord("201", "2.0000000"),
    horizonPaymentRecord("200", "1.0000000"),
  ];
  clock += 120_000;
  const delivered: Array<{ chatId: number; text: string }> = [];
  let failChat2Once = true;
  await watcher.pollDue(async (chatId, text) => {
    if (chatId === 2 && failChat2Once) {
      failChat2Once = false;
      return false;
    }
    delivered.push({ chatId, text });
    return true;
  });
  // Chat 1 got both 201 and 202; Chat 2 failed on 201 and stopped to preserve order.
  assert.equal(delivered.filter((d) => d.chatId === 1).length, 2);
  assert.equal(delivered.filter((d) => d.chatId === 2).length, 0);

  // Next poll: Chat 1 receives NO duplicates; Chat 2 receives 201 and 202 once each.
  clock += 30_000;
  await watcher.pollDue(async (chatId, text) => {
    delivered.push({ chatId, text });
    return true;
  });
  assert.equal(delivered.filter((d) => d.chatId === 1).length, 2);
  assert.equal(delivered.filter((d) => d.chatId === 2).length, 2);
  assert.match(delivered.filter((d) => d.chatId === 2)[0].text, /2\.0000000 XLM/);
  assert.match(delivered.filter((d) => d.chatId === 2)[1].text, /3\.0000000 XLM/);
});

test("watcher enforces per-chat and global limits and runs end-to-end inside runBot", async () => {
  let clock = 10_000;
  let records = [horizonPaymentRecord("500", "4.0000000")];
  const fakeHorizon: typeof fetch = async () => json({ _embedded: { records } });

  const watcher = createPaymentAlertWatcher({
    readIncomingPayments: (address, opts) => fetchIncomingPayments(address, { ...opts, fetchImpl: fakeHorizon }),
    now: () => clock,
    baseIntervalMs: 30_000,
    maxPerChat: 1,
    maxTotalAddresses: 2,
  });
  const botDeps = deps({ watcher });

  // Limit checks
  assert.match(await handleMessage(`/watch ${DESTINATION}`, 50, botDeps), /Watching/);
  assert.match(await handleMessage(`/watch ${SOURCE}`, 50, botDeps), /at most 1 addresses per chat/);
  assert.match(await handleMessage(`/watch ${SOURCE}`, 51, botDeps), /Watching/);
  assert.match(await handleMessage(`/watch ${THIRD_ACCOUNT}`, 52, botDeps), /maximum number of addresses/);

  // Clear for clean runBot end-to-end test
  watcher.unwatch(50, "all");
  watcher.unwatch(51, "all");

  const controller = new AbortController();
  const sent: Array<{ chat_id: number; text: string }> = [];
  let pollStep = 0;

  const fakeTelegram: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body));
    if (url.endsWith("/getUpdates")) {
      pollStep += 1;
      if (pollStep === 1) {
        return json({ ok: true, result: [{ update_id: 1, message: { chat: { id: 77 }, text: `/watch ${DESTINATION}` } }] });
      }
      if (pollStep === 2) {
        clock += 30_000;
        records = [horizonPaymentRecord("501", "9.5000000"), horizonPaymentRecord("500", "4.0000000")];
        return json({ ok: true, result: [] });
      }
      controller.abort();
      return json({ ok: true, result: [] });
    }
    sent.push(body);
    return json({ ok: true });
  };

  await runBot({ token: "test-token", deps: botDeps, signal: controller.signal, fetchImpl: fakeTelegram, sleep: async () => undefined });
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /Watching/);
  assert.match(sent[1].text, /^Incoming payment seen on Testnet:/);
  assert.match(sent[1].text, /9\.5000000 XLM/);

  const sample: IncomingPayment = {
    operationId: "501",
    pagingToken: "501",
    transactionHash: HASH,
    from: SOURCE,
    to: DESTINATION,
    amount: "9.5000000",
    asset: { type: "issued", code: "USDC", issuer: ISSUER },
    createdAt: "2026-12-20T08:00:00Z",
  };
  assert.match(formatIncomingPaymentAlert(sample), /9\.5000000 USDC \(issuer /);
});
