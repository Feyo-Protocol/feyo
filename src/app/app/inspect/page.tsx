import TransactionInspector from "./TransactionInspector";

export const metadata = {
  title: "Inspect a Stellar transaction | Feyo",
  description: "Read-only, local inspection of Stellar transaction XDR. No signing or submission.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function InspectPage() {
  return <TransactionInspector />;
}
