"use client";
import { useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { PaymentStatus } from "@/components/payment/PaymentStatus";
import { paymentStatusFromVerifiedEvidence, type PaymentStatusData } from "@/components/payment/status-model";
import { PaymentPreview } from "@/components/PaymentPreview";
import { PaymentQr } from "@/components/payment/PaymentQr";
import { PaymentVerification } from "@/components/payment/PaymentVerification";
import { SessionDraftList } from "@/components/payment/SessionDraftList";
import { AssetDomainCheck } from "@/components/payment/AssetDomainCheck";
import { ReceiveAccount } from "@/components/payment/Onboarding";
import { verifyTestnetPayment, type TestnetHorizonVerificationClient } from "@/lib/stellar/payment-verification";
import { STELLAR_TESTNET_PASSPHRASE } from "@/lib/stellar/network";

const hash = "ab".repeat(32);
const source = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const fakeClient: TestnetHorizonVerificationClient = {
  horizonUrl: "https://horizon-testnet.stellar.org",
  networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  getTransaction: async () => json({ hash, ledger: 123, successful: true, created_at: "2026-11-20T10:00:00Z", source_account: source, operation_count: 1 }),
  getOperations: async () => json({ _embedded: { records: [{ id: "123", transaction_hash: hash, transaction_successful: true, source_account: source, type: "payment", from: source, to: destination, amount: "1.0000000", asset_type: "native" }] } }),
};
export default function Gallery() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [verified, setVerified] = useState<PaymentStatusData | undefined>();
  const { locale, choose } = useLocale();
  useEffect(() => {
    let active = true;
    void verifyTestnetPayment({ network: "testnet", transactionHash: hash, source, destination,
      amountStroops: BigInt(10_000_000), asset: { type: "native", code: "XLM" } },
      { client: fakeClient, now: () => new Date("2026-11-20T10:01:00Z") }).then(result => {
        if (active && result.status === "verified") setVerified(paymentStatusFromVerifiedEvidence(result.evidence));
      });
    return () => { active = false; };
  }, []);
  return <main data-theme={theme} lang={locale} style={{ padding: 32, colorScheme: theme, background: theme === "dark" ? "#121820" : "#fff", color: theme === "dark" ? "#fff" : "#172034" }}>
    <h1>Development gallery — fake data only</h1>
    <p>All examples are synthetic. The verified example uses in-memory responses, not network evidence.</p>
    <label>Theme <select value={theme} onChange={e => setTheme(e.target.value as "light" | "dark")}><option value="light">Light</option><option value="dark">Dark</option></select></label>
    <label>Language <select value={locale} onChange={e => choose(e.target.value === "fr" ? "fr" : "en")}><option value="en">English</option><option value="fr">Français</option></select></label>
    <div inert>
      <section aria-label="Empty status"><PaymentStatus /></section>
      <section aria-label="Loading status"><PaymentStatus retrying onRetry={() => {}} /></section>
      <section aria-label="Error status"><PaymentStatus lookupError="Example network error" onRetry={() => {}} /></section>
      <section aria-label="Uncertain status"><PaymentStatus payment={{ source: "mock", state: "confirming", network: "testnet" }} /></section>
      <section aria-label="Verified fixture status"><h2>Verified fixture, not a real payment</h2>{verified ? <PaymentStatus payment={verified} /> : <p>Loading fake fixture…</p>}</section>
      <section aria-label="Example payment preview"><PaymentPreview /></section>
      <section aria-label="Example QR"><PaymentQr value="example" label="Example QR code" /></section>
      <section aria-label="Example verification panel"><PaymentVerification /></section>
      <section aria-label="Example drafts"><SessionDraftList drafts={[]} selectedId={null} onSelect={() => {}} onClear={() => {}} onClearAll={() => {}} /></section>
      <section aria-label="Example issuer check"><AssetDomainCheck code="USD" issuer={destination} /></section>
      <section aria-label="Example receive panel"><ReceiveAccount balances={null} /></section>
    </div>
    <p>Further actual panels and per-panel error fixtures are still to be added.</p>
  </main>;
}
