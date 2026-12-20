import Link from "next/link";
import { ServiceStatusBanner } from "@/components/reliability/ServiceStatusBanner";

export const metadata = {
  title: "Stellar Testnet Service Status — Feyo",
  description:
    "Read-only status of public Stellar Testnet Horizon and Soroban RPC services.",
};

export default function StatusPage() {
  return (
    <main className="mx-auto max-w-4xl px-5 py-12 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--line)] pb-6">
        <div>
          <p className="text-xs font-bold uppercase tracking-[.16em] text-[var(--muted)]">
            Stellar Testnet · Information only
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">Stellar service status</h1>
        </div>
        <nav aria-label="Status page links" className="flex flex-wrap gap-3 text-sm font-semibold">
          <Link
            href="/app"
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-white"
          >
            Back to workspace
          </Link>
          <Link
            href="/docs"
            className="rounded-lg border border-[var(--line)] px-4 py-2 hover:bg-[var(--accent-soft)]"
          >
            Docs
          </Link>
        </nav>
      </div>

      <div className="mt-8">
        <ServiceStatusBanner variant="detailed" />
      </div>
    </main>
  );
}
