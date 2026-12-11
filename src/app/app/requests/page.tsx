import PaymentRequests from "./PaymentRequests";

export const metadata = {
  title: "Testnet payment requests",
  description: "Create and review a reusable Stellar Testnet XLM payment request.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function PaymentRequestsPage() {
  return <PaymentRequests />;
}
