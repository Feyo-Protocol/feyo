"use client";
import { useState } from "react";
import { PaymentStatus } from "@/components/payment/PaymentStatus";
import { PaymentPreview } from "@/components/PaymentPreview";
import { PaymentQr } from "@/components/payment/PaymentQr";

export default function Gallery() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [language, setLanguage] = useState<"en" | "fr">("en");
  return <main data-theme={theme} lang={language} style={{ padding: 32, background: theme === "dark" ? "#121820" : "#fff", color: theme === "dark" ? "#fff" : "#172034" }}>
    <h1>Development gallery — fake data only</h1>
    <p>This partial gallery does not connect a wallet, contact a network or establish payment evidence.</p>
    <label>Theme <select value={theme} onChange={e => setTheme(e.target.value as "light" | "dark")}><option value="light">Light</option><option value="dark">Dark</option></select></label>
    <label>Language <select value={language} onChange={e => setLanguage(e.target.value as "en" | "fr")}><option value="en">English</option><option value="fr">Français</option></select></label>
    <section aria-label="Empty status"><PaymentStatus /></section>
    <section aria-label="Loading status"><PaymentStatus retrying onRetry={() => {}} /></section>
    <section aria-label="Error status"><PaymentStatus lookupError="Example network error" onRetry={() => {}} /></section>
    <section aria-label="Uncertain status"><PaymentStatus payment={{ source: "mock", state: "confirming", network: "testnet" }} /></section>
    <section aria-label="Example payment preview"><PaymentPreview /></section>
    <section aria-label="Example QR"><PaymentQr value="example" label="Example QR code" /></section>
    <p>Verified examples and additional actual panels are still to be added; demo data cannot constitute real verification.</p>
  </main>;
}
