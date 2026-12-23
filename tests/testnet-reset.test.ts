import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";
import {
  buildUnsignedTestnetPaymentPreview,
  confirmUnsignedPaymentReview,
} from "../src/lib/stellar/payment-preview";
import {
  persistSignedTestnetPaymentAttempt,
  reconcileTestnetPaymentAttempt,
  submitPersistedTestnetPaymentAttempt,
} from "../src/lib/stellar/payment-attempt";
import { createPaymentIntent, createPaymentIntentId } from "../src/lib/payments/intent";
import {
  checkForTestnetReset,
  isFromBeforeReset,
  readObservedTestnetEpoch,
  TESTNET_RESET_STORAGE_KEY,
  writeObservedTestnetEpoch,
} from "../src/lib/stellar/testnet-reset";

const senderKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 51));
const recipientKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 52));
const SOURCE = senderKey.publicKey();
const RECIPIENT = recipientKey.publicKey();

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    snapshot: () => new Map(map),
  };
}

const fakeLock = async <R,>(_name: string, fn: () => Promise<R>) => fn();

function horizonRoot(options: {
  passphrase?: string;
  latestLedger?: number;
  elderLedger?: number;
  ledgerHash?: string;
}): typeof fetch {
  return (async (url: string | URL | Request) => {
    const u = new URL(String(url));
    if (u.pathname === "/") {
      return new Response(
        JSON.stringify({
          network_passphrase: options.passphrase ?? STELLAR_TESTNET_PASSPHRASE,
          history_latest_ledger: options.latestLedger ?? 500_000,
          history_elder_ledger: options.elderLedger ?? 1,
        }),
        { status: 200 },
      );
    }
    if (u.pathname === "/ledgers") {
      return new Response(
        JSON.stringify({
          _embedded: {
            records: [
              {
                sequence: options.latestLedger ?? 500_000,
                hash: options.ledgerHash ?? "a".repeat(64),
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (u.pathname.startsWith("/ledgers/")) {
      return new Response(
        JSON.stringify({
          sequence: Number(u.pathname.split("/").pop()),
          hash: options.ledgerHash ?? "a".repeat(64),
        }),
        { status: 200 },
      );
    }
    // Unfunded account 404
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

test("recorded Testnet reset is detected via ledger regression, passphrase change, or ledger hash mismatch without deleting user data", async () => {
  const storage = makeStorage();
  storage.setItem("feyo.contacts.v1", JSON.stringify({ version: 1, contacts: [{ label: "Alice", address: RECIPIENT }] }));

  // 1. Baseline observation
  const baseline = await checkForTestnetReset(storage, {
    fetchImpl: horizonRoot({ latestLedger: 950_000, ledgerHash: "1".repeat(64) }),
    now: () => new Date("2026-12-18T10:00:00Z"),
  });
  assert.equal(baseline.status, "normal");
  assert.equal(baseline.epoch.highestLedger, 950_000);

  // 2. Ledger sequence drops back to 420 -> reset detected!
  const reset = await checkForTestnetReset(storage, {
    fetchImpl: horizonRoot({ latestLedger: 420, ledgerHash: "2".repeat(64) }),
    now: () => new Date("2026-12-20T10:00:00Z"),
  });
  assert.equal(reset.status, "reset_detected");
  if (reset.status === "reset_detected") {
    assert.match(reset.reason, /restarted|950000|420/i);
    assert.equal(reset.epoch.previousHighestLedger, 950_000);
  }
  // User's saved contacts were NOT deleted
  assert.ok(storage.getItem("feyo.contacts.v1")?.includes(RECIPIENT));

  // 3. Passphrase change also triggers reset detection
  const storage2 = makeStorage();
  await checkForTestnetReset(storage2, {
    fetchImpl: horizonRoot({ latestLedger: 1000 }),
    now: () => new Date("2026-12-18T10:00:00Z"),
  });
  const passReset = await checkForTestnetReset(storage2, {
    fetchImpl: horizonRoot({
      passphrase: "Test SDF Network ; Reset 2026",
      latestLedger: 1005,
    }),
    now: () => new Date("2026-12-20T10:00:00Z"),
  });
  assert.equal(passReset.status, "reset_detected");
  if (passReset.status === "reset_detected") {
    assert.match(passReset.reason, /passphrase/i);
  }

  // 4. Ledger hash mismatch at previously recorded ledger sequence triggers reset detection even if sequence caught up
  const storage3 = makeStorage();
  await checkForTestnetReset(storage3, {
    fetchImpl: horizonRoot({ latestLedger: 1000, ledgerHash: "a".repeat(64) }),
    now: () => new Date("2026-12-18T10:00:00Z"),
  });
  const hashReset = await checkForTestnetReset(storage3, {
    fetchImpl: horizonRoot({ latestLedger: 2500, ledgerHash: "b".repeat(64) }),
    now: () => new Date("2026-12-20T10:00:00Z"),
  });
  assert.equal(hashReset.status, "reset_detected");
  if (hashReset.status === "reset_detected") {
    assert.match(hashReset.reason, /different hash/i);
  }
});

test("a normal unfunded account or Horizon outage does not cause a false alarm", async () => {
  const storage = makeStorage();
  const fetchImpl = horizonRoot({ latestLedger: 1000, ledgerHash: "a".repeat(64) });

  const first = await checkForTestnetReset(storage, {
    fetchImpl,
    now: () => new Date("2026-12-18T10:00:00Z"),
  });
  assert.equal(first.status, "normal");

  // Confirm an account lookup returns 404 (unfunded account) while ledger sequence advances normally
  const accountCheck = await fetchImpl(`https://horizon-testnet.stellar.org/accounts/${SOURCE}`);
  assert.equal(accountCheck.status, 404);

  const second = await checkForTestnetReset(storage, {
    fetchImpl: horizonRoot({ latestLedger: 1050, ledgerHash: "a".repeat(64) }),
    now: () => new Date("2026-12-18T10:05:00Z"),
  });
  assert.equal(second.status, "normal");
  assert.equal(readObservedTestnetEpoch(storage)?.resetDetectedAt, undefined);

  // A Horizon server a few ledgers behind, or one far behind with the same history, is not a reset
  for (const latestLedger of [1040, 1049]) {
    const lagging = await checkForTestnetReset(storage, { fetchImpl: horizonRoot({ latestLedger }) });
    assert.equal(lagging.status, "normal");
  }
  const noSample = makeStorage();
  writeObservedTestnetEpoch(noSample, { version: 1, networkPassphrase: STELLAR_TESTNET_PASSPHRASE, highestLedger: 5000, observedAt: "2026-12-18T10:00:00Z" });
  assert.equal((await checkForTestnetReset(noSample, { fetchImpl: horizonRoot({ latestLedger: 4999 }) })).status, "normal");

  // Horizon outage returns unavailable, never reset_detected
  const down = await checkForTestnetReset(storage, {
    fetchImpl: (async () => {
      throw new TypeError("offline");
    }) as typeof fetch,
  });
  assert.equal(down.status, "unavailable");
  assert.equal(readObservedTestnetEpoch(storage)?.resetDetectedAt, undefined);
});

test("saved attempts from before the reset cannot be submitted and send zero POST requests", async () => {
  const storage = makeStorage();
  const createdBefore = new Date("2026-12-18T10:00:00Z");
  const resetAt = new Date("2026-12-20T10:00:00Z");

  let postCount = 0;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "POST") {
      postCount += 1;
      return new Response("{}", { status: 200 });
    }
    const u = new URL(String(url));
    if (u.pathname === `/accounts/${SOURCE}`) {
      return new Response(
        JSON.stringify({
          account_id: SOURCE,
          sequence: "100",
          subentry_count: 0,
          num_sponsoring: 0,
          num_sponsored: 0,
          thresholds: { med_threshold: 1 },
          signers: [{ type: "ed25519_public_key", key: SOURCE, weight: 1 }],
          balances: [{ asset_type: "native", balance: "50.0000000", selling_liabilities: "0.0000000" }],
        }),
        { status: 200 },
      );
    }
    if (u.pathname === `/accounts/${RECIPIENT}`) {
      return new Response(
        JSON.stringify({
          account_id: RECIPIENT,
          sequence: "1",
          balances: [{ asset_type: "native", balance: "10.0000000" }],
        }),
        { status: 200 },
      );
    }
    if (u.pathname === "/fee_stats") {
      return new Response(
        JSON.stringify({ last_ledger_base_fee: "100", fee_charged: { p70: "100" } }),
        { status: 200 },
      );
    }
    if (u.pathname === "/ledgers") {
      return new Response(
        JSON.stringify({
          _embedded: { records: [{ sequence: 50000, base_reserve_in_stroops: 5_000_000, closed_at: createdBefore.toISOString() }] },
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const intentRes = createPaymentIntent({
    intentId: createPaymentIntentId(),
    idempotencyKey: "11111111-1111-4111-8111-111111111111",
    destination: RECIPIENT,
    amount: "5",
    asset: { type: "native", code: "XLM" },
    network: "testnet",
  });
  assert.ok(intentRes.ok);

  const previewRes = await buildUnsignedTestnetPaymentPreview(SOURCE, intentRes.intent, {
    fetchImpl,
    now: () => createdBefore,
  });
  assert.ok(previewRes.ok);
  const reviewRes = confirmUnsignedPaymentReview(previewRes.preview, {
    acknowledged: true,
    now: () => createdBefore,
  });
  assert.ok(reviewRes.ok);

  const tx = TransactionBuilder.fromXDR(previewRes.preview.unsignedXdr, STELLAR_TESTNET_PASSPHRASE) as Transaction;
  tx.sign(senderKey);

  const persisted = await persistSignedTestnetPaymentAttempt(reviewRes.review, tx.toXDR(), {
    storage,
    now: () => createdBefore,
    withLock: fakeLock,
  });
  assert.ok(persisted.ok);

  // Record a Testnet reset after the attempt was created
  writeObservedTestnetEpoch(storage, {
    version: 1,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    highestLedger: 120,
    observedAt: resetAt.toISOString(),
    resetDetectedAt: resetAt.toISOString(),
    previousHighestLedger: 950_000,
    resetReason: "Testnet ledger restarted from 950000 to 120.",
  });

  // Attempting to submit MUST be blocked with zero POSTs
  const submitOutcome = await submitPersistedTestnetPaymentAttempt(persisted.attempt, {
    storage,
    fetchImpl,
    confirmWallet: async () => true,
    now: () => resetAt,
    withLock: fakeLock,
  });
  assert.equal(submitOutcome.status, "blocked");
  assert.match(submitOutcome.message, /from before the reset/i);
  assert.equal(postCount, 0);

  // Reading the ledger still works, so an old attempt can be proven expired and cleared.
  const afterExpiry = new Date(resetAt.getTime() + 60_000);
  const reconcileOutcome = await reconcileTestnetPaymentAttempt(persisted.attempt, {
    fetchImpl: (async (url: string | URL | Request) =>
      new URL(String(url)).pathname === "/ledgers"
        ? Response.json({ _embedded: { records: [{ sequence: 130, closed_at: afterExpiry.toISOString() }] } })
        : new Response("{}", { status: 404 })) as typeof fetch,
    now: () => afterExpiry,
  });
  assert.equal(reconcileOutcome.status, "expired");
});

test("old receipts are marked 'from before the reset' while post-reset receipts are not", () => {
  const storage = makeStorage();
  writeObservedTestnetEpoch(storage, {
    version: 1,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    highestLedger: 500,
    observedAt: "2026-12-20T12:00:00Z",
    resetDetectedAt: "2026-12-20T12:00:00Z",
    previousHighestLedger: 900_000,
    resetReason: "Testnet reset.",
  });
  const epoch = readObservedTestnetEpoch(storage);
  assert.ok(epoch);
  assert.ok(storage.getItem(TESTNET_RESET_STORAGE_KEY));

  // Receipt from before the reset -> true
  assert.equal(
    isFromBeforeReset({ createdAt: "2026-12-19T08:00:00Z", ledger: 850_000 }, epoch),
    true,
  );
  // Receipt from after the reset -> false
  assert.equal(
    isFromBeforeReset({ createdAt: "2026-12-20T13:00:00Z", ledger: 510 }, epoch),
    false,
  );
});
