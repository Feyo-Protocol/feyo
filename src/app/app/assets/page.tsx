import AssetDirectory from "./AssetDirectory";

export const metadata = {
  title: "Explore Stellar Testnet assets",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function AssetDirectoryPage() {
  return <AssetDirectory />;
}
