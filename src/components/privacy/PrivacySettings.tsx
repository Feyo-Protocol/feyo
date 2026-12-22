"use client";

import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { HIDE_BALANCES_STORAGE_KEY, PRIVACY_SETTINGS_CHANGED, readHideBalances, saveHideBalances } from "../../lib/privacy";

interface PrivacySettingsValue {
  hideBalances: boolean;
  setHideBalances(hidden: boolean): boolean;
}

const PrivacySettingsContext = createContext<PrivacySettingsValue>({ hideBalances: false, setHideBalances: () => false });
let inMemoryChoice: boolean | null = null;

function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

function snapshot(): boolean {
  return inMemoryChoice ?? readHideBalances(browserStorage());
}

function subscribe(update: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === HIDE_BALANCES_STORAGE_KEY || event.key === null) update();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(PRIVACY_SETTINGS_CHANGED, update);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(PRIVACY_SETTINGS_CHANGED, update);
  };
}

export function PrivacySettingsProvider({ children }: { children: ReactNode }) {
  const hideBalances = useSyncExternalStore(subscribe, snapshot, () => true);
  const value = useMemo<PrivacySettingsValue>(() => ({
    hideBalances,
    setHideBalances(hidden) {
      const saved = saveHideBalances(browserStorage(), hidden);
      inMemoryChoice = saved ? null : hidden;
      window.dispatchEvent(new Event(PRIVACY_SETTINGS_CHANGED));
      return saved;
    },
  }), [hideBalances]);
  return <PrivacySettingsContext.Provider value={value}>{children}</PrivacySettingsContext.Provider>;
}

export function usePrivacySettings() {
  return useContext(PrivacySettingsContext);
}
