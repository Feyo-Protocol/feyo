"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  formatRequestTimeLeft,
  isIssuedRequestAsset,
  isRequestExpired,
} from "@/lib/payments/request";
import { parseSharedInput, type SharedInputOutcome } from "@/lib/payments/share";
import { RecipientWarning } from "@/components/payment/Recipients";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";

const emptySubscribe = () => () => {};
const SCRUBBED_SECRET_SENTINEL = "__feyo_refused_secret__";

function readShareSnapshot(): string | null {
  if (typeof window === "undefined") return null;
  if (window.location.search) return window.location.search;
  const historyState = window.history.state as { feyoRefusedSecret?: boolean } | null;
  if (historyState?.feyoRefusedSecret) return SCRUBBED_SECRET_SENTINEL;
  return "";
}

export default function ShareTarget() {
  const search = useSyncExternalStore(
    emptySubscribe,
    readShareSnapshot,
    () => null,
  );
  const origin = useSyncExternalStore(
    emptySubscribe,
    () => window.location.origin,
    () => "",
  );
  const [nowMs] = useState(() => Date.now());

  const parsed: SharedInputOutcome | null =
    search === null
      ? null
      : search === SCRUBBED_SECRET_SENTINEL
        ? {
            kind: "refused_secret",
            message:
              "Refused: this looks like a Stellar secret key or recovery phrase. Feyo never asks for secrets and did not save this text.",
          }
        : (() => {
            const params = new URLSearchParams(search);
            return parseSharedInput(
              {
                title: params.get("title"),
                text: params.get("text"),
                url: params.get("url"),
              },
              origin || undefined,
            );
          })();

  useEffect(() => {
    if (parsed?.kind === "refused_secret" && window.location.search) {
      window.history.replaceState({ feyoRefusedSecret: true }, "", "/app/share");
    }
  }, [parsed?.kind]);

  return (
    <main className="workspace-shell">
      <header className="workspace-nav">
        <Link className="workspace-brand" href="/">
          feyo
        </Link>
        <nav aria-label="Shared item navigation">
          <Link href="/app">Payment workspace</Link>
          <Link href="/app/requests">Payment requests</Link>
          <Link href="/app/receipt">Verify receipt</Link>
        </nav>
        <span className="network-pill">Stellar Testnet</span>
      </header>

      <section className="workspace-heading">
        <div>
          <p className="workspace-eyebrow">Shared into Feyo · Stellar Testnet</p>
          <h1>Review shared content before acting.</h1>
          <p>
            Shared text and links are untrusted. Review every detail below before opening a flow.
            Feyo never starts, signs, or sends a payment by itself.
          </p>
        </div>
      </section>

      {parsed === null && (
        <section className="workspace-card request-panel">
          <p role="status">Reading shared content…</p>
        </section>
      )}

      {parsed?.kind === "empty" && (
        <section className="workspace-card request-panel" data-testid="share-empty">
          <h2>Nothing was shared</h2>
          <p role="status">{parsed.message}</p>
          <div className="sent-request-actions">
            <Link className="refresh-button sent-request-link" href="/app">
              Open payment workspace
            </Link>
            <Link className="refresh-button sent-request-link" href="/app/requests">
              Payment requests
            </Link>
            <Link className="refresh-button sent-request-link" href="/app/receipt">
              Verify receipt
            </Link>
          </div>
        </section>
      )}

      {parsed?.kind === "refused_secret" && (
        <section className="workspace-card request-panel" data-testid="share-refused-secret">
          <h2>Secret key or recovery phrase refused</h2>
          <p className="field-error" role="alert">
            {parsed.message}
          </p>
          <p>
            Close the app you shared from and make sure the secret was not sent to anyone. Feyo
            cleared the address bar and saved nothing.
          </p>
          <div className="sent-request-actions">
            <Link className="refresh-button sent-request-link" href="/app">
              Return to payment workspace
            </Link>
          </div>
        </section>
      )}

      {parsed?.kind === "invalid" && (
        <section className="workspace-card request-panel" data-testid="share-invalid">
          <h2>Cannot open shared content</h2>
          <p className="field-error" role="alert">
            {parsed.message}
          </p>
          <p>
            Changed, damaged, or unrecognized links are never accepted. Ask the sender for a fresh
            Stellar Testnet link or public address.
          </p>
          <div className="sent-request-actions">
            <Link className="refresh-button sent-request-link" href="/app">
              Payment workspace
            </Link>
            <Link className="refresh-button sent-request-link" href="/app/requests">
              Payment requests
            </Link>
            <Link className="refresh-button sent-request-link" href="/app/receipt">
              Verify receipt
            </Link>
          </div>
        </section>
      )}

      {parsed?.kind === "request" && (() => {
        const { request } = parsed;
        const issued = isIssuedRequestAsset(request.asset) ? request.asset : null;
        const expired = isRequestExpired(request, nowMs);
        const timeLeft = request.expiresAt
          ? formatRequestTimeLeft(request.expiresAt, nowMs)
          : null;
        return (
          <section
            className="workspace-card request-panel"
            aria-labelledby="shared-request-title"
            data-testid="share-request"
          >
            <p className="card-kicker">
              {parsed.source === "sep7"
                ? "SHARED SEP-7 REQUEST · STELLAR TESTNET"
                : "SHARED PAYMENT REQUEST · STELLAR TESTNET"}
            </p>
            <h2 id="shared-request-title">Payment request details</h2>
            {parsed.agentProposed && (
              <p role="alert">
                Proposed by an AI agent. Independently verify every detail before using it.
              </p>
            )}
            <dl className="sent-request-details">
              <div>
                <dt>Recipient</dt>
                <dd>
                  <code>{request.destination}</code>
                </dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>
                  <SensitiveAmount
                    value={request.amount}
                    unit={issued ? `${issued.code} (issued asset)` : "XLM (native)"}
                  />
                </dd>
              </div>
              {issued && (
                <div>
                  <dt>Asset issuer</dt>
                  <dd>
                    <code>{issued.issuer}</code>
                  </dd>
                </div>
              )}
              {request.expiresAt && (
                <div>
                  <dt>Expires (UTC)</dt>
                  <dd>
                    <time dateTime={request.expiresAt}>{request.expiresAt}</time>
                    {timeLeft && (
                      <span>{expired ? " · Expired" : ` · ${timeLeft.label}`}</span>
                    )}
                  </dd>
                </div>
              )}
              {parsed.senderMessage && (
                <div>
                  <dt>Sender message</dt>
                  <dd>{parsed.senderMessage}</dd>
                </div>
              )}
            </dl>
            {expired && (
              <p className="request-expiry-alert" role="alert">
                This payment request has expired. Ask the sender for a new request link.
              </p>
            )}
            <RecipientWarning address={request.destination} />
            <p>
              Opening this request only opens the review screen. No draft, signature, or payment has
              been created.
            </p>
            <div className="sent-request-actions">
              <Link className="create-draft-button sent-request-link" href={parsed.reviewHref}>
                Open payment request
              </Link>
              <Link className="refresh-button sent-request-link" href="/app">
                Cancel
              </Link>
            </div>
          </section>
        );
      })()}

      {parsed?.kind === "receipt" && (() => {
        const { expected, amount } = parsed.claim;
        return (
          <section
            className="workspace-card request-panel"
            aria-labelledby="shared-receipt-title"
            data-testid="share-receipt"
          >
            <p className="card-kicker">SHARED RECEIPT CLAIM · STELLAR TESTNET</p>
            <h2 id="shared-receipt-title">Claimed receipt details (not checked yet)</h2>
            <p>
              This link is only a claim until you check it against Stellar Testnet Horizon.
            </p>
            <dl className="sent-request-details">
              <div>
                <dt>Transaction hash</dt>
                <dd>
                  <code>{expected.transactionHash}</code>
                </dd>
              </div>
              <div>
                <dt>Source</dt>
                <dd>
                  <code>{expected.source}</code>
                </dd>
              </div>
              <div>
                <dt>Destination</dt>
                <dd>
                  <code>{expected.destination}</code>
                </dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>
                  <SensitiveAmount
                    value={amount}
                    unit={`${expected.asset.code} (${expected.asset.type})`}
                  />
                </dd>
              </div>
              {expected.asset.type === "issued" && (
                <div>
                  <dt>Asset issuer</dt>
                  <dd>
                    <code>{expected.asset.issuer}</code>
                  </dd>
                </div>
              )}
              {Object.hasOwn(expected, "memo") && (
                <div>
                  <dt>Expected memo</dt>
                  <dd>
                    {expected.memo === null
                      ? "None"
                      : expected.memo?.type === "text"
                        ? `Text: ${expected.memo.value}`
                        : `ID: ${expected.memo?.value}`}
                  </dd>
                </div>
              )}
            </dl>
            <div className="sent-request-actions">
              <Link className="create-draft-button sent-request-link" href={parsed.verifyHref}>
                Check receipt on Testnet
              </Link>
              <Link className="refresh-button sent-request-link" href="/app">
                Cancel
              </Link>
            </div>
          </section>
        );
      })()}

      {parsed?.kind === "address" && (
        <section
          className="workspace-card request-panel"
          aria-labelledby="shared-address-title"
          data-testid="share-address"
        >
          <p className="card-kicker">SHARED STELLAR ADDRESS · STELLAR TESTNET</p>
          <h2 id="shared-address-title">Public Stellar address</h2>
          <dl className="sent-request-details">
            <div>
              <dt>Full address</dt>
              <dd>
                <code>{parsed.destination.address}</code>
              </dd>
            </div>
            {parsed.destination.muxedId !== undefined && (
              <>
                <div>
                  <dt>Base account</dt>
                  <dd>
                    <code>{parsed.destination.baseAddress}</code>
                  </dd>
                </div>
                <div>
                  <dt>Muxed recipient ID</dt>
                  <dd>
                    <code>{parsed.destination.muxedId}</code>
                  </dd>
                </div>
              </>
            )}
          </dl>
          <RecipientWarning address={parsed.destination.address} />
          <p>
            A Stellar address does not prove who owns it or which network it belongs to. Feyo uses
            Stellar Testnet only. Continuing only fills the recipient address for you to review; it
            never creates, signs, or sends a payment.
          </p>
          <div className="sent-request-actions">
            <Link className="create-draft-button sent-request-link" href={parsed.payHref}>
              Start payment to this address
            </Link>
            <Link className="refresh-button sent-request-link" href="/app">
              Cancel
            </Link>
          </div>
        </section>
      )}
    </main>
  );
}
