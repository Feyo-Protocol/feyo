import SalesCounter from "./SalesCounter";

export const metadata = {
  title: "Sales counter",
  description: "Fast Stellar Testnet point-of-sale counter with full-screen QR, live payment watching, ledger verification and daily CSV summary.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function SalesCounterPage() {
  return <SalesCounter />;
}
