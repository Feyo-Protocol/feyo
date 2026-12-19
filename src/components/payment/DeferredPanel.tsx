"use client";
import { useEffect, useState, type ComponentType } from "react";
/** Nonessential, read-only tools load on request. Payment attempt controls remain eagerly mounted. */
export function DeferredPanel<P extends object>({ title, load, panelProps, autoOpen = false, resetKey }: { resetKey?: string; autoOpen?: boolean; title: string; load: () => Promise<ComponentType<P>>; panelProps: P }) {
  const [Panel, setPanel] = useState<ComponentType<P> | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  useEffect(() => {
    if (!autoOpen) return;
    let active = true;
    void load().then(component => { if (active) setPanel(() => component); }, () => { if (active) setState("error"); });
    return () => { active = false; };
  }, [autoOpen, load]);
  async function open() { setState("loading"); try { const component = await load(); setPanel(() => component); setState("idle"); } catch { setState("error"); } }
  return <div style={{ minHeight: 140 }}>{Panel ? <Panel key={resetKey} {...panelProps} /> : <section className="workspace-card"><h2>{title}</h2>{state === "error" && <p role="alert">This tool could not load. You can retry without repeating any payment.</p>}<button type="button" disabled={state === "loading" || (autoOpen && state !== "error")} onClick={() => void open()}>{state === "loading" ? "Loading tool…" : state === "error" ? `Retry ${title}` : `Open ${title}`}</button></section>}</div>;
}
