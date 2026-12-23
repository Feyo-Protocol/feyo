"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  deleteAllPaymentHistory,
  deletePaymentHistoryEntry,
  paymentHistoryStorageKey,
  readTestnetPaymentHistory,
  updatePaymentHistoryCheck,
  type PaymentHistoryCheck,
  type PaymentHistoryEntry,
  type PaymentHistoryRead,
} from "@/lib/payments/history";
import { verifyTestnetPaymentWithTimeout } from "@/lib/stellar/payment-verification";
import {
  isFromBeforeReset,
  readObservedTestnetEpoch,
  TESTNET_RESET_STORAGE_KEY,
  type ObservedTestnetEpoch,
} from "@/lib/stellar/testnet-reset";
import { VerifiedPaymentReceipt } from "./VerifiedPaymentReceipt";
import { SensitiveAmount } from "../privacy/SensitiveAmount";

function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

function displayAmount(entry: PaymentHistoryEntry): string {
  const units = BigInt(entry.amountStroops);
  const whole = units / BigInt(10_000_000);
  const fraction = (units % BigInt(10_000_000)).toString().padStart(7, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function checkText(check: PaymentHistoryCheck): string {
  return check.replaceAll("_", " ");
}

export function PaymentHistoryPanel({ account, refreshToken = 0 }: { account: string | undefined; refreshToken?: number }) {
  const [history, setHistory] = useState<PaymentHistoryRead>({ status: "ok", entries: [], skippedEntries: 0 });
  const [resetEpoch, setResetEpoch] = useState<ObservedTestnetEpoch | null>(null);
  const [feedback, setFeedback] = useState("");
  const [busyHash, setBusyHash] = useState("");
  const [freshEvidence, setFreshEvidence] = useState<Record<string, unknown>>({});
  const checkController = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    const storage = browserStorage();
    setResetEpoch(readObservedTestnetEpoch(storage));
    if (!account || !storage) {
      setHistory({ status: "unavailable", entries: [], skippedEntries: 0 });
      return;
    }
    setHistory(readTestnetPaymentHistory(storage, account));
  }, [account]);

  useEffect(() => {
    let active = true;
    checkController.current?.abort();
    checkController.current = null;
    queueMicrotask(() => {
      if (!active) return;
      setBusyHash("");
      setFeedback("");
      setFreshEvidence({});
      refresh();
    });
    if (!account) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === paymentHistoryStorageKey(account) || event.key === TESTNET_RESET_STORAGE_KEY) refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      active = false;
      window.removeEventListener("storage", onStorage);
      checkController.current?.abort();
      checkController.current = null;
    };
  }, [account, refresh, refreshToken]);

  async function check(entry: PaymentHistoryEntry) {
    const storage = browserStorage();
    if (!account || !storage || busyHash) return;
    const controller = new AbortController();
    checkController.current = controller;
    setBusyHash(entry.transactionHash);
    setFreshEvidence((current) => { const next = { ...current }; delete next[entry.transactionHash]; return next; });
    const result = await verifyTestnetPaymentWithTimeout({
      network: "testnet",
      transactionHash: entry.transactionHash,
      source: entry.source,
      destination: entry.destination,
      amountStroops: BigInt(entry.amountStroops),
      asset: entry.asset,
      operationType: entry.operationType ?? "payment",
    }, { signal: controller.signal });
    if (controller.signal.aborted) return;
    const ledger = "ledger" in result && Number.isSafeInteger(result.ledger) ? result.ledger : undefined;
    const updated = await updatePaymentHistoryCheck(storage, account, entry.transactionHash, result.status as PaymentHistoryCheck, ledger);
    if (controller.signal.aborted) return;
    setHistory(readTestnetPaymentHistory(storage, account));
    setFeedback(updated.ok ? `Checked ${entry.transactionHash.slice(0, 12)}: ${result.status.replaceAll("_", " ")}.` : updated.message);
    if (result.status === "verified") setFreshEvidence((current) => ({ ...current, [entry.transactionHash]: result.evidence }));
    setBusyHash("");
    checkController.current = null;
  }

  async function removeEntry(hash: string) {
    if (!account || !browserStorage()) return;
    const result = await deletePaymentHistoryEntry(browserStorage()!, account, hash);
    setFeedback(result.ok ? "Payment removed from this browser's local history." : result.message);
    refresh();
    setFreshEvidence((current) => { const next = { ...current }; delete next[hash]; return next; });
  }

  async function clearAll() {
    if (!account || !browserStorage()) return;
    const result = await deleteAllPaymentHistory(browserStorage()!, account);
    setFeedback(result.ok ? "Local payment history cleared from this browser." : result.message);
    refresh();
    setFreshEvidence({});
  }

  if (!account) return null;
  return <section className="recipient-readiness payment-history" aria-labelledby="payment-history-title">
    <div className="recipient-readiness__heading"><div><p className="recipient-readiness__eyebrow">PRIVATE LOCAL HISTORY · TESTNET</p><h3 id="payment-history-title">Finished payments</h3></div></div>
    <p className="recipient-readiness__message">This list is stored only in this browser for the connected account. It contains public ledger facts, never signed XDR. Clearing browser storage removes it; this is not an encrypted backup.</p>
    {history.status === "unavailable" ? <p role="alert">Local payment history is unavailable in this browser.</p> : history.status === "corrupt" ? <p role="alert">The local history envelope is corrupt. Finished attempt facts could not be recovered.</p> : <>
      {history.skippedEntries > 0 && <p role="status">{history.skippedEntries} malformed or duplicate local history item(s) were skipped.</p>}
      {history.entries.length === 0 ? <p>No finished payments are saved for this account in this browser.</p> : <>
        <ul className="payment-history__list">{history.entries.map((entry) => {
          const preReset = isFromBeforeReset({ createdAt: entry.finishedAt, ledger: entry.ledger }, resetEpoch);
          return <li key={entry.transactionHash} className="payment-history__item" data-testid="payment-history-item" data-pre-reset={preReset ? "true" : undefined}>
          <strong>{entry.operationType === "create_account" ? "Account creation · " : ""}<SensitiveAmount value={displayAmount(entry)} unit={entry.asset.code} /> · {preReset ? "From before the reset" : `past result: ${entry.outcome}`}</strong>
          {preReset && <p data-testid="history-pre-reset-label">This receipt is from before the reset. Earlier Testnet transactions no longer exist on the new network; Feyo kept this record until you clear it from <Link href="/app/privacy">Privacy &amp; saved data</Link>.</p>}
          <p>To <code>{entry.destination}</code></p>
          <p>Hash <code>{entry.transactionHash}</code></p>
          <p>Ledger {entry.ledger} · finished {new Date(entry.finishedAt).toLocaleString()} · last check: {preReset && (entry.lastCheck === "not_found" || entry.lastCheck === "failed") ? "from before the reset" : checkText(entry.lastCheck)} ({new Date(entry.lastCheckedAt).toLocaleString()})</p>
          <div className="unsigned-preview__review">
            <button className="recipient-readiness__retry" type="button" disabled={!!busyHash} onClick={() => void check(entry)}>{busyHash === entry.transactionHash ? "Checking…" : "Check exact hash again"}</button>
            <button className="recipient-readiness__retry" type="button" onClick={() => void removeEntry(entry.transactionHash)}>Delete from this browser</button>
          </div>
          {freshEvidence[entry.transactionHash] !== undefined ? <VerifiedPaymentReceipt evidence={freshEvidence[entry.transactionHash]} /> : null}
        </li>;
        })}</ul>
        <button className="recipient-readiness__retry" type="button" disabled={!!busyHash} onClick={() => void clearAll()}>Clear all local history</button>
      </>}
    </>}
    <p role="status" aria-live="polite">{feedback}</p>
  </section>;
}
