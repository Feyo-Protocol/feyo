import ReceiptCheck from "./ReceiptCheck";

export const metadata = {
  title: "Check a Testnet receipt",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ReceiptPage() {
  return <ReceiptCheck />;
}
