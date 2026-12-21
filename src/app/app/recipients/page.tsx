import Link from "next/link";
import { RecipientGroups } from "@/components/payment/RecipientGroups";
import { RecipientImport } from "@/components/payment/RecipientImport";

export const metadata = {
  title: "Saved recipients",
  description: "Import, export and group recipients saved in this browser.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function RecipientsPage() {
  return <main className="workspace-shell recipient-tools">
    <header className="workspace-nav"><Link className="workspace-brand" href="/app"><span>f</span> feyo</Link><nav aria-label="Recipient navigation"><Link href="/app">Workspace</Link><Link href="/app/batch">Batch payouts</Link></nav><span className="network-pill"><i /> Stellar Testnet</span></header>
    <section className="workspace-heading"><div><p className="workspace-eyebrow">Only in this browser</p><h1>Saved recipients</h1><p>Move recipients in and out as CSV, and group the people you pay together.</p></div></section>
    <RecipientImport />
    <RecipientGroups />
  </main>;
}
