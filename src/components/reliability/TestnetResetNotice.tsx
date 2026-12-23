"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  checkForTestnetReset,
  readObservedTestnetEpoch,
  STELLAR_TESTNET_RESET_URL,
  TESTNET_RESET_STORAGE_KEY,
  type ObservedTestnetEpoch,
} from "../../lib/stellar/testnet-reset";

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Checks Testnet Horizon network metadata against previously recorded observations
 * and displays a clear reset notice + "Start again" checklist when a reset happened.
 * Never deletes user data automatically. Reads the network only when `check` is true;
 * otherwise it shows a reset this browser already recorded.
 */
export function TestnetResetNotice({ check = false }: { check?: boolean }) {
  const [epoch, setEpoch] = useState<ObservedTestnetEpoch | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const storage = browserStorage();

    const syncLocal = () => {
      const existing = readObservedTestnetEpoch(storage);
      if (active && existing?.resetDetectedAt) {
        setEpoch(existing);
        setReason(
          existing.resetReason ??
            "A Stellar Testnet reset was detected from Horizon network data.",
        );
      }
    };
    queueMicrotask(syncLocal);

    if (check) void checkForTestnetReset(storage, { signal: controller.signal }).then((result) => {
      if (!active || controller.signal.aborted) return;
      if (result.status === "reset_detected") {
        setEpoch(result.epoch);
        setReason(result.reason);
        // Storage events only reach other tabs, so tell the panels on this page too.
        window.dispatchEvent(new StorageEvent("storage", { key: TESTNET_RESET_STORAGE_KEY }));
      }
    });

    const onStorage = (event: StorageEvent) => {
      if (event.key === TESTNET_RESET_STORAGE_KEY) syncLocal();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener("storage", onStorage);
    };
  }, [check]);

  if (!epoch?.resetDetectedAt) return null;

  return (
    <section
      className="workspace-card reliability-warning"
      role="alert"
      aria-labelledby="testnet-reset-title"
      data-testid="testnet-reset-notice"
    >
      <p className="card-kicker">STELLAR TESTNET RESET DETECTED</p>
      <h2 id="testnet-reset-title">Stellar Testnet was reset</h2>
      <p>
        {reason} Stellar resets Testnet periodically, which erases all earlier accounts,
        trustlines, and transactions. Feyo did not delete any of your saved browser data.
      </p>
      <p>
        <a
          href={STELLAR_TESTNET_RESET_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          Read the Stellar Testnet reset announcements and schedule
        </a>
      </p>

      <div data-testid="testnet-reset-checklist">
        <h3>Start again checklist</h3>
        <ol>
          <li>
            <strong>Fund your account again:</strong> Use Friendbot (
            <a href="#balances">Get free test XLM</a> in the Balances panel) to recreate your
            Testnet account.
          </li>
          <li>
            <strong>Add trustlines again:</strong> Any issued assets you previously held require
            fresh trustlines after a reset.
          </li>
          <li>
            <strong>Review saved data:</strong> Saved attempts and receipts from earlier are marked{" "}
            <em>from before the reset</em> and old saved attempts cannot be submitted on the new
            network. Review or clear local data on{" "}
            <Link href="/app/privacy">Privacy &amp; saved data</Link>.
          </li>
          <li>
            <strong>Saved recipients still work:</strong> Your saved recipient public addresses are
            still valid after a reset, but those accounts may not exist on the new Testnet yet until
            they are funded.
          </li>
        </ol>
      </div>
    </section>
  );
}
