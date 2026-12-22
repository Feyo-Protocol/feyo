"use client";

import { useEffect, useRef, useState } from "react";
import { createVerifiedTestnetReceipt, shareableTestnetReceipt } from "../../lib/payments/receipt";
import { receiptFragment } from "../../lib/payments/receipt-link";
import { parseStellarDestination } from "../../lib/stellar/address";
import { explorerUrl } from "./status-model";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";

interface VerifiedPaymentReceiptProps {
  /** Unknown at the UI boundary so copied or caller-built objects fail closed. */
  evidence: unknown;
}

export function VerifiedPaymentReceipt({ evidence }: VerifiedPaymentReceiptProps) {
  const [copyFeedback, setCopyFeedback] = useState("");
  const { hideBalances } = usePrivacySettings();
  const copyRequest = useRef(0);
  useEffect(() => () => { copyRequest.current += 1; }, [evidence]);

  const receipt = createVerifiedTestnetReceipt(evidence);
  if (!receipt) return null;
  const shareable = shareableTestnetReceipt(receipt);
  if (!shareable) return null;
  const destination = parseStellarDestination(receipt.destination);
  const fragment = receiptFragment(receipt);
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

  return (
    <section className="verified-receipt" aria-label="Verified Testnet payment receipt" data-testid="verified-receipt">
      <p className="verified-receipt__eyebrow">INDEPENDENT LEDGER EVIDENCE</p>
      <h4>{receipt.operationType === "create_account" ? "Testnet account-creation record" : "Testnet payment record"}</h4>
      {receipt.operationType === "create_account" ? (
        <p>Creates a new account with XLM. This record was created from a successful <code>create_account</code> operation checked against Stellar Testnet Horizon; it is not a payment to an existing account.</p>
      ) : (
        <p>This record was created from a successful payment operation checked against Stellar Testnet Horizon. It does not prove who operated either wallet or that goods, fiat, or a Mainnet payment were delivered.</p>
      )}
      <dl className="verified-receipt__details">
        <div><dt>Network</dt><dd>Stellar Testnet</dd></div>
        <div><dt>Amount</dt><dd><SensitiveAmount value={receipt.amount} unit={receipt.asset.code} /></dd></div>
        <div><dt>Memo</dt><dd>{receipt.memo === null ? "None" : receipt.memo.type === "text" ? `Text: ${receipt.memo.value}` : `ID: ${receipt.memo.value}`}</dd></div>
        {receipt.asset.type === "issued" && <div><dt>Asset issuer</dt><dd><code>{receipt.asset.issuer}</code></dd></div>}
        <div><dt>Ledger</dt><dd>{receipt.ledger}</dd></div>
        <div><dt>Ledger closed</dt><dd>{receipt.ledgerClosedAt}</dd></div>
        <div><dt>Verified at</dt><dd>{receipt.verifiedAt}</dd></div>
        <div><dt>Verification source</dt><dd>Stellar Testnet Horizon</dd></div>
        <div><dt>Transaction hash</dt><dd><code>{receipt.transactionHash}</code></dd></div>
        <div><dt>Ledger operation</dt><dd>{receipt.operationType === "create_account" ? "Creates a new account (create_account)" : "Payment"} · {receipt.operationId}</dd></div>
        <div><dt>Source</dt><dd><code>{receipt.source}</code></dd></div>
        <div><dt>Destination</dt><dd><code>{receipt.destination}</code>{destination?.muxedId !== undefined && <small>Muxed destination · base account <code>{destination.baseAddress}</code> · recipient ID <code>{destination.muxedId}</code></small>}</dd></div>
      </dl>
      <p className="verified-receipt__warning">Sharing the full transaction hash lets others find both public wallet addresses on-chain. The copied version shortens displayed addresses, but the hash remains linkable.</p>
      <p><a href={ledgerUrl} target="_blank" rel="noopener noreferrer">Open public Testnet ledger record (opens in a new tab)</a></p>
      <button className="verified-receipt__copy" type="button" onClick={() => void copyReceipt()}>Copy shareable receipt</button>
      <p className="verified-receipt__warning">The link includes both full public addresses and payment details. Anyone with it can look up the transaction.</p>
      {fragment && <button className="verified-receipt__copy" type="button" onClick={() => void copyReceipt(true)}>Copy receipt link</button>}
      <p className="verified-receipt__feedback" role="status" aria-live="polite" aria-atomic="true" data-testid="receipt-copy-feedback">{copyFeedback}</p>
      <details className="verified-receipt__share"><summary>Preview shareable text</summary>{hideBalances ? <p>Receipt contents are hidden by your privacy setting.</p> : <pre>{shareable}</pre>}</details>
      <p className="verified-receipt__caveat">Testnet assets have no monetary value. Recheck the transaction on the public ledger before relying on copied text.</p>
    </section>
  );
}
