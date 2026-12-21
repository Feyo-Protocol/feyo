import Link from "next/link";
import { ServiceStatusPanel } from "@/components/reliability/ServiceStatusPanel";

export const metadata = {
  title: "Stellar service status",
  description: "Current state of the public Stellar Testnet services Feyo reads from.",
  robots: { index: false, follow: false },
};

export default function StatusPage() {
  return <main className="workspace-shell">
    <header className="workspace-nav"><Link className="workspace-brand" href="/"><span>f</span> feyo</Link><Link href="/app">Payment workspace</Link><span className="network-pill"><i /> Stellar Testnet</span></header>
    <section className="workspace-heading"><div><p className="workspace-eyebrow">Public Testnet services</p><h1>Service status</h1><p>Feyo reads Stellar Testnet through two public services. If one has a problem, some checks may fail even though nothing is wrong on your side.</p></div></section>
    <ServiceStatusPanel />
    <p className="status-note">For information only. This page never allows, blocks, signs or sends a payment, and a working service does not prove that a payment succeeded. Check the exact transaction hash for that.</p>
  </main>;
}
