"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  bulkStatusLabel,
  checkBulkReceipts,
  exportBulkReceiptsCsv,
  MAX_BULK_RECEIPTS,
  parseBulkReceiptInput,
  type BulkReceiptItem,
} from "@/lib/payments/bulk-receipts";
import { parseReceiptFragment } from "@/lib/payments/receipt-link";
import { shareOrCopy } from "@/lib/payments/share";
import {
  verifyTestnetPaymentWithTimeout,
  type TestnetPaymentVerificationResult,
} from "@/lib/stellar/payment-verification";
import { VerifiedPaymentReceipt } from "@/components/payment/VerifiedPaymentReceipt";
import { PanelBoundary } from "@/components/reliability/PanelBoundary";
import { StatusLink } from "@/components/reliability/StatusLink";
import { TestnetResetNotice } from "@/components/reliability/TestnetResetNotice";
import { readObservedTestnetEpoch } from "@/lib/stellar/testnet-reset";
import { PaymentQr } from "@/components/payment/PaymentQr";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";

function subscribe(change: () => void) {
  window.addEventListener("hashchange", change);
  return () => window.removeEventListener("hashchange", change);
}

function badgeTone(status: BulkReceiptItem["status"]): "open" | "expired" | "closed" {
  if (status === "verified") return "open";
  if (status === "could_not_check" || status === "malformed" || status === "cancelled" || status === "failed" || status === "mismatched") {
    return "expired";
  }
  return "closed";
}

export default function ReceiptCheck() {
  const fragment = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => null,
  );
  return (
    <main className="workspace-shell">
      <header className="workspace-nav no-print">
        <Link className="workspace-brand" href="/">
          feyo
        </Link>
        <nav aria-label="Receipt navigation">
          <Link href="/app">Payment workspace</Link>
          <Link href="/app/receipt">Check many receipts</Link>
        </nav>
        <span className="network-pill">Stellar Testnet</span>
      </header>
      <TestnetResetNotice />
      {fragment !== null && (
        fragment === "" ? (
          <PanelBoundary title="Bulk receipt check">
            <BulkReceiptChecker />
          </PanelBoundary>
        ) : (
          <PanelBoundary title="Receipt check">
            <Claim key={fragment} fragment={fragment} />
          </PanelBoundary>
        )
      )}
    </main>
  );
}

function BulkReceiptChecker() {
  const [input, setInput] = useState("");
  const [parseError, setParseError] = useState("");
  const [items, setItems] = useState<BulkReceiptItem[]>([]);
  const [checking, setChecking] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  async function startCheck(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    active.current?.abort();
    setParseError("");
    setStatusMessage("");
    const parsed = parseBulkReceiptInput(input);
    if (!parsed.ok) {
      setItems([]);
      setParseError(parsed.message);
      return;
    }

    const controller = new AbortController();
    active.current = controller;
    setChecking(true);
    setItems(parsed.items);
    setStatusMessage(`Checking ${parsed.items.length} receipt link${parsed.items.length === 1 ? "" : "s"} against Testnet Horizon…`);

    const finalItems = await checkBulkReceipts(parsed.items, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (active.current === controller) {
          setItems([...progress]);
        }
      },
    });
    if (active.current !== controller) return;
    active.current = null;
    setChecking(false);
    setItems(finalItems);
    const verifiedCount = finalItems.filter((item) => item.status === "verified").length;
    const duplicateCount = finalItems.filter((item) => item.status === "duplicate").length;
    const problemCount = finalItems.length - verifiedCount - duplicateCount;
    setStatusMessage(
      controller.signal.aborted
        ? `Cancelled. ${verifiedCount} checked match${verifiedCount === 1 ? "" : "es"}, ${duplicateCount} duplicate${duplicateCount === 1 ? "" : "s"}, ${problemCount} unchecked or failed.`
        : `Finished checking ${finalItems.length} line${finalItems.length === 1 ? "" : "s"}: ${verifiedCount} verified, ${duplicateCount} duplicate${duplicateCount === 1 ? "" : "s"}, ${problemCount} not verified.`,
    );
  }

  function cancelCheck() {
    active.current?.abort();
  }

  function downloadCsv() {
    if (items.length === 0) return;
    const csv = exportBulkReceiptsCsv(items);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "feyo-testnet-receipts.csv";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="workspace-card batch-workspace" aria-labelledby="bulk-receipt-title">
      <h1 id="bulk-receipt-title">Check many Testnet receipts</h1>
      <p>Paste up to {MAX_BULK_RECEIPTS} receipt links (one per line). Feyo checks a few at a time against Stellar Testnet Horizon, slows down on rate limits, and marks duplicate transactions. Test assets have no monetary value.</p>
      <form className="draft-form" noValidate onSubmit={(e) => void startCheck(e)}>
        <label htmlFor="bulk-receipt-links">Receipt links (up to {MAX_BULK_RECEIPTS}, one per line)</label>
        <textarea
          id="bulk-receipt-links"
          rows={6}
          spellCheck={false}
          placeholder="/app/receipt#v=1&hash=..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <div className="sent-request-actions">
          <button type="submit" className="create-draft-button" disabled={checking}>
            {checking ? "Checking receipts…" : "Check receipts"}
          </button>
          {checking && (
            <button type="button" className="refresh-button" onClick={cancelCheck}>
              Cancel check
            </button>
          )}
          <button type="button" className="refresh-button" disabled={items.length === 0 || checking} onClick={downloadCsv}>
            Export CSV
          </button>
        </div>
      </form>
      {parseError && <p className="field-error" role="alert">{parseError}</p>}
      {statusMessage && <p role="status" aria-live="polite">{statusMessage}</p>}

      {items.length > 0 && (
        <div className="table-scroll">
          <table>
            <caption>Receipt verification results</caption>
            <thead>
              <tr>
                <th scope="col">Line</th>
                <th scope="col">Result</th>
                <th scope="col">Amount</th>
                <th scope="col">Transaction hash</th>
                <th scope="col">Checked at (UTC)</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.lineNumber} data-testid="bulk-receipt-row" data-status={item.status}>
                  <td>{item.lineNumber}</td>
                  <td>
                    <span className={`sent-request-badge ${badgeTone(item.status)}`}>
                      {bulkStatusLabel(item.status)}
                    </span>
                  </td>
                  <td>{item.amount && item.assetCode ? <SensitiveAmount value={item.amount} unit={item.assetCode} /> : "—"}</td>
                  <td>{item.transactionHash ? <code>{item.transactionHash}</code> : "—"}</td>
                  <td>{item.verifiedAt ? <time dateTime={item.verifiedAt}>{item.verifiedAt}</time> : "—"}</td>
                  <td>{item.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Claim({ fragment }: { fragment: string }) {
  const claim = parseReceiptFragment(fragment);
  const [result, setResult] = useState<
    TestnetPaymentVerificationResult | "checking" | null
  >(null);
  const [shareFeedback, setShareFeedback] = useState("");
  const active = useRef<AbortController | null>(null);
  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "",
  );
  const shareUrl = origin ? origin + "/app/receipt" + fragment : "";
  useEffect(() => () => active.current?.abort(), []);
  if (!claim)
    return (
      <section className="workspace-card request-panel">
        <h1>Invalid receipt link</h1>
        <p role="alert">
          Ask the sender for the complete Testnet receipt link.
        </p>
        <p><Link href="/app/receipt">Check many receipts</Link></p>
      </section>
    );
  const { expected, amount } = claim;
  async function check() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setResult("checking");
    const outcome = await verifyTestnetPaymentWithTimeout(expected, {
      signal: controller.signal,
    });
    if (!controller.signal.aborted && location.hash === fragment)
      setResult(outcome);
  }
  if (result && result !== "checking" && result.status === "verified")
    return (
      <section className="workspace-card request-panel printable-receipt-container">
        <h1 className="no-print">Verified Testnet payment</h1>
        <VerifiedPaymentReceipt evidence={result.evidence} />
        <p className="no-print"><Link href="/app/receipt">Check many receipts</Link></p>
      </section>
    );
  return (
    <section className="workspace-card request-panel">
      <div className="no-print">
        <h1>Claimed, not checked</h1>
        <p>
          This link is a claim. Check the transaction against Stellar Testnet
          Horizon before relying on it. Only a freshly verified receipt can be printed.
        </p>
        {shareUrl && <PaymentQr value={shareUrl} label="QR code for this unverified Testnet receipt claim" />}
        <dl>
          <dt>Transaction hash</dt>
          <dd>
            <code>{expected.transactionHash}</code>
          </dd>
          <dt>Source</dt>
          <dd>
            <code>{expected.source}</code>
          </dd>
          <dt>Destination</dt>
          <dd>
            <code>{expected.destination}</code>
          </dd>
          <dt>Amount</dt>
          <dd>
            <SensitiveAmount value={amount} unit={`${expected.asset.code} (${expected.asset.type})`} />
          </dd>
          {Object.hasOwn(expected, "memo") && <>
            <dt>Expected memo</dt>
            <dd>{expected.memo === null ? "None" : expected.memo?.type === "text" ? `Text: ${expected.memo.value}` : `ID: ${expected.memo?.value}`}</dd>
          </>}
          {expected.asset.type === "issued" && (
            <>
              <dt>Issuer</dt>
              <dd>
                <code>{expected.asset.issuer}</code>
              </dd>
            </>
          )}
        </dl>
        <div className="sent-request-actions">
          <button
            type="button"
            className="refresh-button"
            disabled={result === "checking"}
            onClick={check}
          >
            {result === "checking"
              ? "Checking…"
              : result
                ? "Retry"
                : "Check payment"}
          </button>
          {shareUrl && (
            <button
              type="button"
              className="refresh-button"
              onClick={async () => {
                const outcome = await shareOrCopy({
                  title: "Feyo Testnet receipt link",
                  url: shareUrl,
                  copyValue: shareUrl,
                  copyLabel: "Receipt link",
                });
                setShareFeedback(outcome.message);
              }}
            >
              Share
            </button>
          )}
        </div>
        {shareFeedback && <p role="status" data-testid="receipt-claim-share-feedback">{shareFeedback}</p>}
        <p role="status">
          {result &&
            result !== "checking" &&
            (result.status === "unavailable"
              ? "Could not check with Horizon. Please retry."
              : result.status === "mismatched"
                ? "Payment mismatch. Check the claimed details."
                : result.status === "not_found" &&
                    (() => {
                      try {
                        return !!readObservedTestnetEpoch(window.localStorage)?.resetDetectedAt;
                      } catch {
                        return false;
                      }
                    })()
                  ? "This receipt may be from before the reset — Stellar Testnet resets erase earlier transactions."
                  : result.message)}
        </p>
        {result && result !== "checking" && result.status === "unavailable" && <StatusLink />}
        <p><Link href="/app/receipt">Check many receipts</Link></p>
      </div>
      <p className="print-only-blocked">Only a freshly verified Testnet receipt can be printed. Check this payment against Horizon first.</p>
    </section>
  );
}
