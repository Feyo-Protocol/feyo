"use client";
import { savedAttemptState } from "../../lib/reliability/saved-attempt";
import { useCallback, useSyncExternalStore } from "react";
function subscribe(update: () => void) { const timer = setInterval(update, 1000); window.addEventListener("storage", update); return () => { clearInterval(timer); window.removeEventListener("storage", update); }; }
/** Presence checks are warning hints only. Domain modules still validate and interlock before signing. */
export function useStoredTools(account?: string) {
  const snapshot = useCallback(() => {
    try {
      const attempts = savedAttemptState(localStorage);
      if (attempts === "unreadable") return "unknown";
      const any = attempts === "present";
      return [any, !!(account && localStorage.getItem("feyo.testnet.path-attempt.v3." + account)), !!(account && localStorage.getItem("feyo.testnet.claim-attempt.v1." + account)), localStorage.getItem("feyo.testnet.passkey-wallet.v1") !== null, !!(account && localStorage.getItem("feyo.testnet.refundable-attempt.v1." + account))].map(Number).join(":");
    } catch { return "unknown"; }
  }, [account]);
  const value = useSyncExternalStore(subscribe, snapshot, () => "0:0:0:0:0");
  const parts = value.split(":");
  return { any: parts[0] === "1" || value === "unknown", path: parts[1] === "1", claim: parts[2] === "1", smart: parts[3] === "1", refundable: parts[4] === "1" };
}
export function StoredAttemptNotice({ present }: { present: boolean }) { return present ? <p className="workspace-card" role="alert">A saved Testnet attempt may exist, or storage could not be read. Do not pay again before connecting the original account and checking its original transaction hash. Opening or retrying a tool never submits automatically.</p> : null; }
