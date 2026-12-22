import Link from "next/link";
import WatchAccounts from "./WatchAccounts";

export const metadata = { title: "Watch Testnet accounts", robots: { index: false, follow: false }, referrer: "no-referrer" };
export default function Page() {
  return <main className="workspace-shell recipient-tools">
    <header className="workspace-nav"><Link className="workspace-brand" href="/app"><span>f</span> feyo</Link><nav aria-label="Watch navigation"><Link href="/app">Workspace</Link></nav><span className="network-pill"><i /> Stellar Testnet</span></header>
    <section className="workspace-heading"><div><p className="workspace-eyebrow">View only · Testnet</p><h1>Watch accounts</h1><p>These public addresses stay in this browser. Watching an account does not let you pay from it.</p></div></section>
    <WatchAccounts />
  </main>;
}
