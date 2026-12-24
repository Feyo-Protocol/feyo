"use client";
import { useEffect, useState, type ComponentType } from "react";
/** Nonessential, read-only tools load on request. Payment attempt controls remain eagerly mounted. */
const DESCRIPTIONS: Record<string, string> = {
  "test anchor": "Sign in to Stellar's test anchor and try a test deposit.",
  "path payments": "Pay in one asset while the recipient receives another.",
  "claimable balances": "See and claim payments waiting for this account.",
  "refundable payments": "Send a payment you can take back if it is not claimed.",
  "passkey smart wallet": "Create and use a passkey smart wallet on Testnet.",
  "account statement": "Every balance change for a period, reconciled.",
  "encrypted backup": "Back up or restore Feyo data with a password.",
};
export function DeferredPanel<P extends object>({ title, load, panelProps, autoOpen = false, resetKey, description }: { description?: string; resetKey?: string; autoOpen?: boolean; title: string; load: () => Promise<ComponentType<P>>; panelProps: P }) {
  const [Panel, setPanel] = useState<ComponentType<P> | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  useEffect(() => {
    if (!autoOpen) return;
    let active = true;
    void load().then(component => { if (active) setPanel(() => component); }, () => { if (active) setState("error"); });
    return () => { active = false; };
  }, [autoOpen, load]);
  async function open() { setState("loading"); try { const component = await load(); setPanel(() => component); setState("idle"); } catch { setState("error"); } }
  return <div className="deferred-panel">{Panel ? <Panel key={resetKey} {...panelProps} /> : <section className="workspace-card tool-tile"><h2>{title}</h2>{(description ?? DESCRIPTIONS[title]) && <p>{description ?? DESCRIPTIONS[title]}</p>}{state === "error" && <p role="alert">This tool could not load. You can retry without repeating any payment.</p>}<button type="button" className="tool-tile-button" disabled={state === "loading" || (autoOpen && state !== "error")} onClick={() => void open()}>{state === "loading" ? "Loading tool…" : state === "error" ? `Retry ${title}` : `Open ${title}`}</button></section>}</div>;
}
