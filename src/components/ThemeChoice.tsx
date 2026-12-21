"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { parseThemeChoice, readThemeChoice, resolveTheme, saveThemeChoice, type ThemeChoice as Choice } from "@/lib/theme";

const CHANGED = "feyo:theme-changed";
/** Used only when the browser refuses to store the choice, so it still works until the page closes. */
let unsaved: Choice | null = null;

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
const currentChoice = () => unsaved ?? readThemeChoice(browserStorage());

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener(CHANGED, update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener(CHANGED, update);
  };
}

/** Keeps the page in step with the choice, other tabs and the operating system while it is open. */
export function ThemeSync() {
  useEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => { document.documentElement.dataset.theme = resolveTheme(currentChoice(), system.matches); };
    apply();
    system.addEventListener("change", apply);
    const unsubscribe = subscribe(apply);
    return () => {
      system.removeEventListener("change", apply);
      unsubscribe();
    };
  }, []);
  return null;
}

export function ThemeChoice() {
  const choice = useSyncExternalStore(subscribe, currentChoice, () => "system" as const);
  const [notice, setNotice] = useState("");
  return <footer className="theme-bar">
    <label htmlFor="theme-choice">Theme</label>
    <select id="theme-choice" value={choice} onChange={(event) => {
      const next = parseThemeChoice(event.target.value);
      const saved = saveThemeChoice(browserStorage(), next);
      unsaved = saved ? null : next;
      setNotice(saved ? "" : "This browser did not save the choice. It applies until you close the page.");
      window.dispatchEvent(new Event(CHANGED));
    }}>
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
    {notice && <span role="alert">{notice}</span>}
  </footer>;
}
