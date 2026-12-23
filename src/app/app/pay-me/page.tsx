import PayMeProfilePage from "./PayMeProfile";

export const metadata = {
  title: "Pay me profile · Stellar Testnet",
  description: "Create or open a Stellar Testnet pay-me profile page with optional home-domain proof.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function Page() {
  return <PayMeProfilePage />;
}
