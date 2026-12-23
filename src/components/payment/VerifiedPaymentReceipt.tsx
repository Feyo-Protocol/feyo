"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createVerifiedTestnetReceipt, shareableTestnetReceipt } from "../../lib/payments/receipt";
import { receiptFragment } from "../../lib/payments/receipt-link";
import { shareOrCopy } from "../../lib/payments/share";
import { receiptLiveCheckUrl } from "../../lib/payments/bulk-receipts";
import { parseStellarDestination } from "../../lib/stellar/address";
import { PaymentQr } from "./PaymentQr";
import { explorerUrl } from "./status-model";
import { SensitiveAmount } from "../privacy/SensitiveAmount";
import { usePrivacySettings } from "../privacy/PrivacySettings";

interface VerifiedPaymentReceiptProps {
  /** Unknown at the UI boundary so copied or caller-built objects fail closed. */
  evidence: unknown;
  /** Optional origin override (used in server/unit tests for deterministic live-check QR URLs). */
  liveCheckOrigin?: string;
}

const emptySubscribe = () => () => {};
const DEFAULT_LIVE_ORIGIN = "https://feyo-silk.vercel.app";

export function VerifiedPaymentReceipt({ evidence, liveCheckOrigin }: VerifiedPaymentReceiptProps) {
  const [copyFeedback, setCopyFeedback] = useState("");
  const { hideBalances } = usePrivacySettings();
  const copyRequest = useRef(0);
  const browserOrigin = useSyncExternalStore(
    emptySubscribe,
    () => window.location.origin,
    () => DEFAULT_LIVE_ORIGIN,
  );
  useEffect(() => () => { copyRequest.current += 1; }, [evidence]);

  const receipt = createVerifiedTestnetReceipt(evidence);
  if (!receipt) return null;
  const shareable = shareableTestnetReceipt(receipt);
  if (!shareable) return null;
  const destination = parseStellarDestination(receipt.destination);
  const fragment = receiptFragment(receipt);
  const liveCheckUrl = receiptLiveCheckUrl(receipt, liveCheckOrigin ?? browserOrigin);
  const shareableText = shareable;
  const ledgerUrl = explorerUrl(receipt.transactionHash, receipt.network);
  if (!ledgerUrl) return null;

  async function copyReceipt(link = false) {
    const request = ++copyRequest.current;
    setCopyFeedback("");
    try {
      if (typeof navigator.clipboard?.writeText !== "function") {
        setCopyFeedback(link ? "Clipboard unavailable. Link not copied." : "Clipboard unavailable. Open the shareable text below to copy it manually.");
        return;
      }
      await navigator.clipboard.writeText(link ? window.location.origin + "/app/receipt" + fragment : shareableText);
      if (request === copyRequest.current) setCopyFeedback(link ? "Receipt link copied." : "Shareable Testnet receipt copied.");
    } catch {
      if (request === copyRequest.current) setCopyFeedback(link ? "Could not copy the link." : "Could not copy the receipt. Open the shareable text below to copy it manually.");
    }
  }

  async function shareReceiptLink() {
    if (!fragment) return;
    const request = ++copyRequest.current;
    setCopyFeedback("");
    const receiptUrl = window.location.origin + "/app/receipt" + fragment;
    const result = await shareOrCopy({
      title: "Feyo Testnet payment receipt",
      url: receiptUrl,
      copyValue: receiptUrl,
      copyLabel: "Receipt link",
    });
    if (request === copyRequest.current) setCopyFeedback(result.message);
  }

  return (
    <section className="verified-receipt printable-receipt" aria-label="Verified Testnet payment receipt" data-testid="verified-receipt">
      <p className="verified-receipt__eyebrow">INDEPENDENT LEDGER EVIDENCE</p>
      <h4>{receipt.operationType === "create_account" ? "Testnet account-creation record" : "Testnet payment record"}</h4>
      {receipt.operationType === "create_account" ? (
        <p>Creates a new account with XLM. This record was created from a successful <code>create_account</code> operation checked against Stellar Testnet Horizon; it is not a payment to an existing account.</p>
      ) : (
        <p>This record was created from a successful payment operation checked against Stellar Testnet Horizon. It does not prove who operated either wallet or that goods, fiat, or a Mainnet payment were delivered.</p>
      )}
      <p className="verified-receipt__print-notice">
        <strong>A printed copy is not proof.</strong> Checked at <time dateTime={receipt.verifiedAt}>{receipt.verifiedAt}</time>. Scan the QR code or open the receipt link to run a live check against Stellar Testnet Horizon.
      </p>
      <div className="verified-receipt__layout">
        <dl className="verified-receipt__details">
          <div><dt>Network</dt><dd>Stellar Testnet</dd></div>
          <div><dt>Amount</dt><dd><SensitiveAmount value={receipt.amount} unit={receipt.asset.code} /></dd></div>
          <div><dt>Memo</dt><dd>{receipt.memo === null ? "None" : receipt.memo.type === "text" ? `Text: ${receipt.memo.value}` : `ID: ${receipt.memo.value}`}</dd></div>
          {receipt.asset.type === "issued" && <div><dt>Asset issuer</dt><dd><code>{receipt.asset.issuer}</code></dd></div>}
          <div><dt>Ledger</dt><dd>{receipt.ledger}</dd></div>
          <div><dt>Ledger time (UTC)</dt><dd><time dateTime={receipt.ledgerClosedAt}>{receipt.ledgerClosedAt}</time></dd></div>
          <div><dt>Checked at (UTC)</dt><dd><time dateTime={receipt.verifiedAt}>{receipt.verifiedAt}</time></dd></div>
          <div><dt>Verification source</dt><dd>Stellar Testnet Horizon</dd></div>
          <div><dt>Transaction hash</dt><dd><code>{receipt.transactionHash}</code></dd></div>
          <div><dt>Ledger operation</dt><dd>{receipt.operationType === "create_account" ? "Creates a new account (create_account)" : "Payment"} · {receipt.operationId}</dd></div>
          <div><dt>Source</dt><dd><code>{receipt.source}</code></dd></div>
          <div><dt>Destination</dt><dd><code>{receipt.destination}</code>{destination?.muxedId !== undefined && <small>Muxed destination · base account <code>{destination.baseAddress}</code> · recipient ID <code>{destination.muxedId}</code></small>}</dd></div>
        </dl>
        {liveCheckUrl && (
          <div className="verified-receipt__qr" data-testid="verified-receipt-qr">
            <PaymentQr value={liveCheckUrl} label="QR code to open the live check for this verified Testnet receipt" />
            <p className="field-help">Scan to open live check</p>
          </div>
        )}
      </div>
      <div className="verified-receipt__actions no-print">
        <p className="verified-receipt__warning">Sharing the full transaction hash lets others find both public wallet addresses on-chain. The copied version shortens displayed addresses, but the hash remains linkable.</p>
        <p><a href={ledgerUrl} target="_blank" rel="noopener noreferrer">Open public Testnet ledger record (opens in a new tab)</a></p>
        <div className="sent-request-actions">
          <button className="verified-receipt__copy" type="button" onClick={() => void copyReceipt()}>Copy shareable receipt</button>
          {fragment && <button className="verified-receipt__copy" type="button" onClick={() => void shareReceiptLink()}>Share</button>}
          {fragment && <button className="verified-receipt__copy" type="button" onClick={() => void copyReceipt(true)}>Copy receipt link</button>}
          <button className="verified-receipt__copy" type="button" onClick={() => window.print()}>Print receipt</button>
        </div>
        <p className="verified-receipt__warning">The link includes both full public addresses and payment details. Anyone with it can look up the transaction.</p>
        <p className="verified-receipt__feedback" role="status" aria-live="polite" aria-atomic="true" data-testid="receipt-copy-feedback">{copyFeedback}</p>
        <details className="verified-receipt__share"><summary>Preview shareable text</summary>{hideBalances ? <p>Receipt contents are hidden by your privacy setting.</p> : <pre>{shareable}</pre>}</details>
      </div>
      <p className="verified-receipt__caveat">Testnet assets have no monetary value. A printed copy is not proof — recheck the transaction on the public Testnet ledger before relying on this record.</p>
    </section>
  );
}
