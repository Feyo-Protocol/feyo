"use client";

import { useSyncExternalStore } from "react";
import { browserSavedAttemptState, type SavedAttemptState } from "../../lib/reliability/saved-attempt";

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  return () => window.removeEventListener("storage", update);
}

export function SavedAttemptMessage({ state }: { state: SavedAttemptState }) {
  if (state === "absent") return null;
  return <div className="reliability-warning" role="alert" data-testid="saved-attempt-warning">
    <strong>Do not pay again yet.</strong>
    <p>{state === "present"
      ? "A payment attempt is saved in this browser. It may already have reached Stellar Testnet. Connect the original account in the workspace and check its exact transaction hash first."
      : "Feyo could not read this browser’s storage, so a payment attempt may be saved. Check your earlier payments before paying again."}</p>
  </div>;
}

/** Shown wherever an error could make someone think a payment failed. It never reveals the saved record. */
export function SavedAttemptWarning() {
  const state = useSyncExternalStore(subscribe, browserSavedAttemptState, () => "absent" as const);
  return <SavedAttemptMessage state={state} />;
}
