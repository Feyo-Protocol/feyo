import { CounterScreen } from "./CounterScreen";

export const metadata = {
  title: "Sales counter — Feyo",
  description:
    "Fast Stellar Testnet sales counter with full-screen QR, live payment watching, and daily summary.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function CounterPage() {
  return <CounterScreen />;
}