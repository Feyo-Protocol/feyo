"use client";

import { isContractDestination, parseStellarDestination } from "../../lib/stellar/address";
import { useId, useState } from "react";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";
import type { PaymentIntent } from "@/lib/payments/intent";

export interface SessionDraftListProps {
  drafts: readonly PaymentIntent[];
  selectedId: string | null;
  onSelect: (intentId: string) => void;
  onClear: (intentId: string) => void;
  onClearAll: () => void;
  /** Result of the last draft action, announced politely. */
  feedback?: string;
}

/** Exact UTC creation time; drafts carry canonical ISO-8601 timestamps. */
export function formatDraftCreatedAt(createdAt: string): string {
  return `${createdAt.slice(0, 10)} ${createdAt.slice(11, 19)} UTC`;
}

export function draftAssetLabel(intent: PaymentIntent): string {
  return intent.asset.type === "native" ? "XLM · Native" : `${intent.asset.code} · Issued`;
}

/**
 * Session-only list of local payment drafts (issue #24). It shows draft
 * details only: a draft has no transaction, so this component never renders a
 * submitted or verified state, an explorer link or a transaction hash.
 */
export function SessionDraftList({ drafts, selectedId, onSelect, onClear, onClearAll, feedback }: SessionDraftListProps) {
  const { hideBalances } = usePrivacySettings();
  const headingId = useId();
  const [pending, setPending] = useState<string | "all" | null>(null);
  const pendingDraft = pending && pending !== "all" ? drafts.find((draft) => draft.intentId === pending) : undefined;
  const confirming = pending === "all" || !!pendingDraft;

  return (
    <section className="session-drafts" aria-labelledby={headingId}>
      <div className="session-drafts-heading">
        <h3 id={headingId}>Session drafts <span>({drafts.length})</span></h3>
        {drafts.length > 0 && !confirming && (
          <button type="button" className="session-drafts-clear-all" onClick={() => setPending("all")}>Clear all</button>
        )}
      </div>
      <p className="session-drafts-note">Kept in this tab only for the connected Testnet account. Drafts are not submitted payments and are cleared on disconnect, account or network change, or reload.</p>

      {confirming && (
        <div className="session-drafts-confirm" role="alertdialog" aria-labelledby={`${headingId}-confirm`}>
          <p id={`${headingId}-confirm`}>
            {pending === "all"
              ? `Clear all ${drafts.length} local draft${drafts.length === 1 ? "" : "s"}? This cannot be undone.`
              : hideBalances ? `Clear this ${pendingDraft!.asset.code} local draft? Other drafts are kept.` : `Clear the ${pendingDraft!.amount.value} ${pendingDraft!.asset.code} draft? Other drafts are kept.`}
          </p>
          <div>
            <button
              type="button"
              autoFocus
              onClick={() => {
                if (pending === "all") onClearAll();
                else onClear(pendingDraft!.intentId);
                setPending(null);
              }}
            >
              {pending === "all" ? "Confirm clear all" : "Confirm clear"}
            </button>
            <button type="button" onClick={() => setPending(null)}>Cancel</button>
          </div>
        </div>
      )}

      {drafts.length === 0 ? (
        <p className="session-drafts-empty">No local drafts in this session.</p>
      ) : (
        <ul className="session-drafts-list">
          {drafts.map((draft) => {
            const selected = draft.intentId === selectedId;
            return (
              <li key={draft.intentId} className={selected ? "selected" : undefined} data-testid="session-draft">
                <div className="session-draft-main">
                  <strong className="session-draft-amount"><SensitiveAmount value={draft.amount.value} unit={draft.asset.code} /></strong>
                  <span className="session-draft-badge">Local draft · Not sent</span>
                </div>
                <dl>
                  <div><dt>Asset</dt><dd>{draftAssetLabel(draft)}</dd></div>
                  {draft.asset.type === "issued" && <div><dt>Issuer</dt><dd><code>{draft.asset.issuer}</code></dd></div>}
                  <div><dt>{isContractDestination(draft.destination) ? "Contract recipient" : "Recipient"}</dt><dd><code>{draft.destination}</code>{parseStellarDestination(draft.destination)?.muxedId !== undefined && <small>Base account <code>{parseStellarDestination(draft.destination)?.baseAddress}</code> · recipient ID <code>{parseStellarDestination(draft.destination)?.muxedId}</code></small>}</dd></div>
                  <div><dt>Created</dt><dd><time dateTime={draft.createdAt}>{formatDraftCreatedAt(draft.createdAt)}</time></dd></div>
                  <div><dt>Intent</dt><dd><code>{draft.intentId}</code></dd></div>
                </dl>
                <div className="session-draft-actions">
                  <button
                    type="button"
                    aria-pressed={selected}
                    aria-label={`${selected ? "Selected" : "Select"} draft${hideBalances ? "" : ` ${draft.amount.value} ${draft.asset.code}`} to ${draft.destination}`}
                    onClick={() => onSelect(draft.intentId)}
                  >
                    {selected ? "Selected" : "Select"}
                  </button>
                  <button
                    type="button"
                    aria-label={`Clear draft${hideBalances ? "" : ` ${draft.amount.value} ${draft.asset.code}`} to ${draft.destination}`}
                    onClick={() => setPending(draft.intentId)}
                  >
                    Clear
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="session-drafts-feedback" role="status" aria-live="polite">{feedback ?? ""}</p>
    </section>
  );
}
