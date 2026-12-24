"use client";
import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { message, type Locale, type MessageKey } from "@/lib/i18n/messages";
const Context = createContext<{locale: Locale; choose: (locale: Locale) => void; t: (key: MessageKey) => string}>({ locale: "en", choose: () => {}, t: key => message("en", key) });
const key = "feyo-language";
const listeners = new Set<() => void>();
let fallback: Locale = "en";
function snapshot(): Locale {
  try {
    const stored = localStorage.getItem(key);
    return stored === "fr" || stored === "ar" ? stored : "en";
  } catch { return fallback; }
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => { listeners.delete(listener); window.removeEventListener("storage", listener); };
}
function choose(next: Locale) {
  fallback = next;
  try { localStorage.setItem(key, next); } catch {}
  listeners.forEach(listener => listener());
}
export function LocaleProvider({ children }: { children: ReactNode }) {
  const locale = useSyncExternalStore(subscribe, snapshot, () => "en" as Locale);
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
  }, [locale]);
  return <Context.Provider value={{locale, choose, t: key => message(locale,key)}}>{children}</Context.Provider>;
}
export const useLocale = () => useContext(Context);
export function LanguageChoice() {
  const { locale, choose, t } = useLocale();
  return <label className="language-bar">{t("language")} <select value={locale} onChange={event => choose(event.target.value === "fr" ? "fr" : event.target.value === "ar" ? "ar" : "en")}><option value="en">English</option><option value="fr">Français</option><option value="ar">العربية</option></select></label>;
}
