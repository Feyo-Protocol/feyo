"use client";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { parseReceiptFragment } from "@/lib/payments/receipt-link";
import {
  verifyTestnetPaymentWithTimeout,
  type TestnetPaymentVerificationResult,
} from "@/lib/stellar/payment-verification";
import { VerifiedPaymentReceipt } from "@/components/payment/VerifiedPaymentReceipt";
import { PanelBoundary } from "@/components/reliability/PanelBoundary";
import { StatusLink } from "@/components/reliability/StatusLink";
import { PaymentQr } from "@/components/payment/PaymentQr";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";

function subscribe(change: () => void) {
  window.addEventListener("hashchange", change);
  return () => window.removeEventListener("hashchange", change);
}

export default function ReceiptCheck() {
  const fragment = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => null,
  );
  return (
    <main className="workspace-shell">
      <header className="workspace-nav">
        <Link className="workspace-brand" href="/">
          feyo
        </Link>
        <Link href="/app">Payment workspace</Link>
        <span className="network-pill">Stellar Testnet</span>
      </header>
      {fragment !== null && <PanelBoundary title="Receipt check"><Claim key={fragment} fragment={fragment} /></PanelBoundary>}
    </main>
  );
}

function Claim({ fragment }: { fragment: string }) {
  const claim = parseReceiptFragment(fragment);
  const [result, setResult] = useState<
    TestnetPaymentVerificationResult | "checking" | null
  >(null);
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
      <section className="workspace-card request-panel">
        <h1>Verified Testnet payment</h1>
        <VerifiedPaymentReceipt evidence={result.evidence} />
        {shareUrl && <PaymentQr value={shareUrl} label="QR code for this independently verified Testnet receipt link" />}
      </section>
    );
  return (
    <section className="workspace-card request-panel">
      <h1>Claimed, not checked</h1>
      <p>
        This link is a claim. Check the transaction against Stellar Testnet
        Horizon before relying on it.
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
      <p role="status">
        {result &&
          result !== "checking" &&
          (result.status === "unavailable"
            ? "Could not check with Horizon. Please retry."
            : result.status === "mismatched"
              ? "Payment mismatch. Check the claimed details."
              : result.message)}
      </p>
      {result && result !== "checking" && result.status === "unavailable" && <StatusLink />}
    </section>
  );
}
