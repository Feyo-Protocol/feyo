import type { PaymentIntent } from "./intent";

/**
 * Session-only list of validated local payment drafts (issue #24).
 *
 * Drafts live in component memory only: there is no persistence, analytics or
 * storage. Every list is bound to one wallet scope (connection status, account
 * and network passphrase); a list read under any other scope is empty, so a
 * previous account's drafts are never exposed after a disconnect, account
 * switch or network switch. A draft is not a payment: only `draft` intents
 * without settlement evidence are accepted.
 */

/** A small cap keeps the list reviewable; the oldest drafts are not evicted silently. */
export const MAX_SESSION_DRAFTS = 10;

export interface SessionDraftList {
  scopeKey: string;
  drafts: readonly PaymentIntent[];
  selectedId: string | null;
}

export type AddDraftResult =
  | { ok: true; list: SessionDraftList }
  | { ok: false; reason: "limit_reached" | "duplicate_intent" | "not_a_draft"; list: SessionDraftList };

export interface DraftScopeInput {
  status: string;
  address?: string | null;
  networkPassphrase?: string | null;
}

export function draftScopeKey({ status, address, networkPassphrase }: DraftScopeInput): string {
  return status === "connected" && address && networkPassphrase
    ? `connected|${address}|${networkPassphrase}`
    : "no-account";
}

export function emptyDraftList(scopeKey: string): SessionDraftList {
  return { scopeKey, drafts: [], selectedId: null };
}

/** The list as seen from `scopeKey`: another scope's drafts are never returned. */
export function draftsForScope(list: SessionDraftList, scopeKey: string): SessionDraftList {
  return list.scopeKey === scopeKey ? list : emptyDraftList(scopeKey);
}

export function isSessionDraft(intent: PaymentIntent): boolean {
  return intent.status === "draft" && intent.verification === undefined && intent.network === "testnet";
}

/** Adds a validated draft to the scope's list and selects it. */
export function addDraft(list: SessionDraftList, scopeKey: string, intent: PaymentIntent): AddDraftResult {
  const current = draftsForScope(list, scopeKey);
  if (!isSessionDraft(intent)) return { ok: false, reason: "not_a_draft", list: current };
  if (current.drafts.some((draft) => draft.intentId === intent.intentId)) {
    return { ok: false, reason: "duplicate_intent", list: current };
  }
  if (current.drafts.length >= MAX_SESSION_DRAFTS) return { ok: false, reason: "limit_reached", list: current };
  return { ok: true, list: { scopeKey, drafts: [...current.drafts, intent], selectedId: intent.intentId } };
}

export function selectDraft(list: SessionDraftList, scopeKey: string, intentId: string): SessionDraftList {
  const current = draftsForScope(list, scopeKey);
  return current.drafts.some((draft) => draft.intentId === intentId) ? { ...current, selectedId: intentId } : current;
}

/** Removes one draft; the others are left as they were. */
export function removeDraft(list: SessionDraftList, scopeKey: string, intentId: string): SessionDraftList {
  const current = draftsForScope(list, scopeKey);
  const drafts = current.drafts.filter((draft) => draft.intentId !== intentId);
  if (drafts.length === current.drafts.length) return current;
  const selectedId = current.selectedId === intentId ? drafts.at(-1)?.intentId ?? null : current.selectedId;
  return { scopeKey, drafts, selectedId };
}

export function clearDrafts(scopeKey: string): SessionDraftList {
  return emptyDraftList(scopeKey);
}

export function selectedDraft(list: SessionDraftList): PaymentIntent | undefined {
  return list.drafts.find((draft) => draft.intentId === list.selectedId);
}
