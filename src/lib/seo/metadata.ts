import type { Metadata } from "next";
import { indexable, siteOrigin } from "./site";

const image = { url: "/opengraph-image", width: 1200, height: 630, alt: "Feyo — Stellar Testnet payment workspace" };
export const rootMetadata: Metadata = {
  metadataBase: new URL(siteOrigin()),
  title: { default: "Feyo — Stellar Testnet payment infrastructure", template: "%s | Feyo" },
  description: "Open-source Stellar Testnet payments with explicit wallet approval, controlled submission, payment requests and independently verified receipts.",
  applicationName: "Feyo",
  openGraph: {
    type: "website", siteName: "Feyo", title: "Feyo — Stellar Testnet payment infrastructure",
    description: "Prepare and review Testnet payments, approve them in your wallet, then independently verify the result.",
    images: [image],
  },
  twitter: {
    card: "summary_large_image", title: "Feyo — Stellar Testnet payment infrastructure",
    description: "Testnet payment requests, explicit wallet approval and verified receipts.",
    images: [image.url],
  },
  robots: indexable() ? { index: true, follow: true } : { index: false, follow: false },
};
export const landingMetadata: Metadata = {
  title: "Open-source Stellar Testnet payment workspace",
  description: "Create a Testnet payment request, review an exact payment, approve it in your wallet and verify its ledger result. Test assets have no monetary value.",
  alternates: { canonical: "/" },
  openGraph: { title: "Feyo — open-source Stellar Testnet workspace", description: "Testnet payment requests, user-approved signing, controlled submission and independent verification.", url: "/", images: [image] },
  twitter: { card: "summary_large_image", title: "Feyo — open-source Testnet workspace", description: "Request, review and verify Stellar Testnet payments.", images: [image.url] },
};
export const docsMetadata: Metadata = {
  title: "Developer documentation",
  description: "Feyo architecture, Stellar Testnet integration, payment-intent validation, and clearly identified planned developer and agent integrations.",
  openGraph: { title: "Feyo developer documentation", description: "Explore the current Testnet foundation, architecture, and planned integrations.", url: "/docs", images: [image] },
  twitter: { card: "summary_large_image", title: "Feyo developer documentation", description: "Testnet integration and payment-intent documentation.", images: [image.url] },
};
export const workspaceMetadata: Metadata = {
  title: "Testnet payment workspace",
  description: "Review exact Stellar Testnet payments, approve signing in your wallet, submit separately and verify the original transaction hash.",
  alternates: { canonical: "/app" },
  robots: { index: false, follow: false },
  openGraph: { title: "Feyo — Testnet payment workspace", description: "Explicit wallet approval, separate submission and independent Testnet payment verification.", url: "/app", images: [image] },
  twitter: { card: "summary_large_image", title: "Feyo — Testnet payment workspace", description: "Review, approve and independently verify Testnet payments.", images: [image.url] },
};
