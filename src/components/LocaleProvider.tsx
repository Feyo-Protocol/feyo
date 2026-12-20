"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { message, type Locale, type MessageKey } from "@/lib/i18n/messages";
const Context = createContext({ locale: "en" as Locale, choose: (_locale: Locale) => {}, t: (key: MessageKey) => message("en", key) });
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>("en");
  useEffect(() => {
    try { if (localStorage.getItem("feyo-language") === "fr") setLocale("fr"); } catch {}
  }, []);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  function choose(next: Locale) {
    setLocale(next);
    try { localStorage.setItem("feyo-language", next); } catch {}
  }
  return <Context.Provider value={{locale, choose, t: key => message(locale,key)}}>{children}</Context.Provider>;
}
export const useLocale = () => useContext(Context);
export function LanguageChoice() {
  const { locale, choose, t } = useLocale();
  return <label>{t("language")} <select value={locale} onChange={event => choose(event.target.value === "fr" ? "fr" : "en")}><option value="en">English</option><option value="fr">Français</option></select></label>;
}
