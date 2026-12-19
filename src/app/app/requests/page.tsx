import { isValidStellarPublicKey } from "@/lib/stellar/address";
import PaymentRequests from "./PaymentRequests";

export const metadata = {
  title: "Testnet payment requests",
  description: "Create and review a reusable Stellar Testnet XLM payment request.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function PaymentRequestsPage({
  searchParams,
}: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { code, issuer } = await searchParams;
  const asset = typeof code === "string" && /^[A-Za-z0-9]{1,12}$/.test(code)
    && code.toUpperCase() !== "XLM" && isValidStellarPublicKey(issuer)
    ? { code, issuer } : undefined;
  return <PaymentRequests key={asset ? `${asset.code}:${asset.issuer}` : "native"} asset={asset} />;
}
