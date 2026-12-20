"use client";

import Link from "next/link";
import type { SavedAttemptCheck } from "../../lib/reliability/saved-attempts";

export interface ErrorFallbackViewProps {
  title: string;
  description?: string;
  savedAttempt: SavedAttemptCheck;
  onRetry?: () => void;
  compact?: boolean;
  showHomeLink?: boolean;
}

/**
 * Safe error recovery surface. Never renders raw error messages, stack traces,
 * wallet addresses, or XDR envelopes. "Try again" only resets the UI view and
 * never repeats a transaction submission.
 */
export function ErrorFallbackView({
  title,
  description = "This part of Feyo ran into an unexpected display error. Your wallet keys are untouched.",
  savedAttempt,
  onRetry,
  compact = false,
  showHomeLink = true,
}: ErrorFallbackViewProps) {
  return (
    <section
      role="alert"
      className={
        compact
          ? "rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5"
          : "mx-auto my-12 max-w-xl rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-8"
      }
      aria-label={title}
    >
      <p className="text-xs font-bold uppercase tracking-[.16em] text-[var(--muted)]">
        Recovery notice · Stellar Testnet
      </p>
      <h2 className={compact ? "mt-2 text-lg font-bold" : "mt-2 text-2xl font-bold"}>{title}</h2>
      <p className="mt-2 text-sm text-[var(--muted)]">{description}</p>

      {(savedAttempt.hasSavedAttempt || savedAttempt.unreadable) && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-amber-500/60 bg-amber-500/10 p-4 text-sm"
        >
          <strong>
            {savedAttempt.hasSavedAttempt
              ? "A payment attempt is saved in this browser. Do not pay again before checking it."
              : "Browser storage could not be read. Do not pay again until you check whether a payment attempt is already saved."}
          </strong>
          <p className="mt-1 text-xs text-[var(--muted)]">
            Reloading or resetting this screen will not re-submit a transaction. Check your saved attempt or verify the transaction hash on Testnet before starting a new payment.
          </p>
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3 text-sm">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-white"
          >
            Try again (reload view only)
          </button>
        )}
        <Link
          href="/status"
          className="rounded-lg border border-[var(--line)] px-4 py-2 font-semibold hover:bg-[var(--accent-soft)]"
        >
          Check Stellar service status
        </Link>
        {showHomeLink && (
          <Link
            href="/app"
            className="rounded-lg border border-[var(--line)] px-4 py-2 font-semibold hover:bg-[var(--accent-soft)]"
          >
            Return to workspace
          </Link>
        )}
      </div>
    </section>
  );
}
