import SplitBill from "./SplitBill";

export const metadata = {
  title: "Split a Testnet bill",
  description: "Split a Stellar Testnet total into exact request links and compare incoming payments.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function SplitBillPage() {
  return <SplitBill />;
}
