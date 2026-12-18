// Explicitly invoked only. Never log raw errors, responses or key material.
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { setTimeout as delay } from "node:timers/promises";
import {
  createPaymentIntent,
  createPaymentIntentId,
} from "../.test-build/src/lib/payments/intent.js";
import { createVerifiedTestnetReceipt } from "../.test-build/src/lib/payments/receipt.js";
import {
  buildUnsignedTestnetPaymentPreview,
  confirmUnsignedPaymentReview,
} from "../.test-build/src/lib/stellar/payment-preview.js";
import { signReviewedTestnetPayment } from "../.test-build/src/wallet/payment-signing.js";
import {
  persistSignedTestnetPaymentAttempt,
  submitPersistedTestnetPaymentAttempt,
  reconcileTestnetPaymentAttempt,
} from "../.test-build/src/lib/stellar/payment-attempt.js";
import {
  STELLAR_TESTNET_HORIZON_URL as horizon,
  STELLAR_TESTNET_PASSPHRASE as passphrase,
} from "../.test-build/src/lib/stellar/network.js";
import { liveReport } from "../.test-build/src/lib/stellar/live-report.js";

let step = "network";
let unavailable = false;
let publicHash;
let posts = 0;
const deadline = AbortSignal.timeout(180000);
const watchdog = setTimeout(() => {
  console.log(liveReport(step, "unavailable", publicHash));
  process.exit(2);
}, 185000);
function check(condition) {
  if (!condition) throw new Error();
}
async function request(url, init = {}) {
  const friend = new URL(url).origin === "https://friendbot.stellar.org";
  check((friend && !init.body) || new URL(url).origin === horizon);
  if (init.method === "POST") posts++;
  const signal = AbortSignal.any([
    deadline,
    AbortSignal.timeout(25000),
    ...(init.signal ? [init.signal] : []),
  ]);
  try {
    const response = await fetch(url, { ...init, signal, redirect: "error" });
    if (
      response.status >= 500 ||
      response.status === 429 ||
      response.status === 403 ||
      (friend && !response.ok)
    )
      unavailable = true;
    return response;
  } catch {
    unavailable = true;
    throw new Error();
  }
}
async function json(url, init) {
  const response = await request(url, init);
  check(response.ok);
  try {
    return await response.json();
  } catch {
    unavailable = true;
    throw new Error();
  }
}
const options = { fetchImpl: request, signal: deadline };
const lock = async (_, work) => work();
async function run() {
  check(
    horizon === "https://horizon-testnet.stellar.org" &&
      Networks.TESTNET === passphrase &&
      (await json(horizon)).network_passphrase === Networks.TESTNET,
  );
  const issuer = Keypair.random(),
    sender = Keypair.random(),
    recipient = Keypair.random(),
    other = Keypair.random();
  const source = sender.publicKey(),
    destination = recipient.publicKey();
  const native = { type: "native", code: "XLM" };
  const issued = { type: "issued", code: "FEYO", issuer: issuer.publicKey() };
  const asset = new Asset(issued.code, issued.issuer);
  step = "funding";
  await json("https://friendbot.stellar.org/?addr=" + issuer.publicKey());

  // Only fixture provisioning uses raw SDK operations.
  async function setup(key, ...ops) {
    const id = key.publicKey();
    const { sequence, account_id } = await json(horizon + "/accounts/" + id);
    check(account_id === id);
    const builder = new TransactionBuilder(new Account(id, sequence), {
      fee: "1000",
      networkPassphrase: passphrase,
    });
    for (const op of ops) builder.addOperation(op);
    const tx = builder.setTimeout(90).build();
    tx.sign(key);
    const result = await json(horizon + "/transactions", {
      method: "POST",
      body: new URLSearchParams({ tx: tx.toXDR() }),
    });
    check(
      result.successful &&
        result.hash === Buffer.from(tx.hash()).toString("hex"),
    );
  }
  step = "accounts";
  await setup(
    issuer,
    ...[sender, recipient, other].map((k) =>
      Operation.createAccount({
        destination: k.publicKey(),
        startingBalance: "25",
      }),
    ),
  );
  await setup(sender, Operation.changeTrust({ asset }));
  await setup(
    issuer,
    Operation.payment({ destination: source, asset, amount: "5" }),
  );
  async function preview(asset, amount) {
    const intent = createPaymentIntent({
      intentId: createPaymentIntentId(),
      idempotencyKey: crypto.randomUUID(),
      destination,
      amount,
      asset,
      network: "testnet",
    });
    check(intent.ok);
    return buildUnsignedTestnetPaymentPreview(source, intent.intent, options);
  }
  async function refuse(name, asset, amount, code, reason) {
    step = name;
    const before = posts;
    const result = await preview(asset, amount);
    check(
      !result.ok &&
        result.error.code === code &&
        reason.test(result.error.message) &&
        before === posts,
    );
    console.log(liveReport(step, "passed"));
  }
  await refuse(
    "missing trustline",
    issued,
    "1",
    "issued_asset_not_ready",
    /exactly one trustline/,
  );
  await setup(
    recipient,
    Operation.changeTrust({ asset: new Asset(issued.code, other.publicKey()) }),
  );
  await refuse(
    "wrong issuer",
    issued,
    "1",
    "issued_asset_not_ready",
    /exactly one trustline/,
  );
  await setup(recipient, Operation.changeTrust({ asset }));
  await refuse(
    "low balance",
    issued,
    "6",
    "issued_asset_not_ready",
    /enough available issued asset/,
  );

  const network = { network: "TESTNET", networkPassphrase: passphrase };
  const wallet = {
    isConnected: async () => ({ isConnected: true }),
    getAddress: async () => ({ address: source }),
    getNetwork: async () => network,
    signTransaction: async (xdr, opts) => {
      check(
        opts.address === source && opts.networkPassphrase === Networks.TESTNET,
      );
      const tx = TransactionBuilder.fromXDR(xdr, passphrase);
      tx.sign(sender);
      return { signerAddress: source, signedTxXdr: tx.toXDR() };
    },
  };
  for (const payment of [native, issued]) {
    step = payment === native ? "XLM" : "issued";
    const built = await preview(payment, "1");
    check(built.ok);
    const review = confirmUnsignedPaymentReview(built.preview, {
      acknowledged: true,
    });
    check(review.ok);
    const signed = await signReviewedTestnetPayment(
      review.review,
      wallet,
      () => ({
        status: "connected",
        account: { address: source, network },
        error: null,
      }),
      { ...options, approved: true },
    );
    check(signed.ok);
    const values = new Map();
    const storage = {
      getItem: (k) => values.get(k) ?? null,
      setItem: (k, v) => values.set(k, v),
    };
    const saved = await persistSignedTestnetPaymentAttempt(
      review.review,
      signed.signedXdr,
      { storage, withLock: lock },
    );
    check(saved.ok);
    publicHash = saved.attempt.transactionHash;
    let outcome = await submitPersistedTestnetPaymentAttempt(saved.attempt, {
      ...options,
      storage,
      withLock: lock,
      confirmWallet: async () =>
        sender.publicKey() === source &&
        network.networkPassphrase === Networks.TESTNET,
    });
    for (let i = 0; i < 4 && outcome.status === "pending"; i++) {
      await delay(2000);
      outcome = await reconcileTestnetPaymentAttempt(saved.attempt, options);
    }
    if (outcome.status === "pending") unavailable = true;
    check(
      outcome.status === "verified" &&
        createVerifiedTestnetReceipt(outcome.verification.evidence)
          ?.transactionHash === publicHash,
    );
    console.log(liveReport(step, "passed", publicHash));
    publicHash = undefined;
  }
  await setup(
    recipient,
    Operation.manageData({ name: "config.memo_required", value: "1" }),
  );
  await refuse(
    "memo required",
    native,
    "1",
    "memo_required",
    /requires a memo/,
  );
}
try {
  await run();
} catch {
  const outage = unavailable || deadline.aborted;
  console.log(liveReport(step, outage ? "unavailable" : "failed", publicHash));
  process.exitCode = outage ? 2 : 1;
} finally {
  clearTimeout(watchdog);
}
