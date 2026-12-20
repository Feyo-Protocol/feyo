import Link from "next/link";

export const metadata = {
  title: "Page not found — Feyo",
};

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-xl flex-col justify-center px-6 py-16">
      <p className="text-xs font-bold uppercase tracking-[.16em] text-[var(--muted)]">
        404 · Stellar Testnet
      </p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight">Page not found</h1>
      <p className="mt-3 text-sm text-[var(--muted)]">
        This address does not match a page in Feyo. Your wallet and any saved Testnet attempts in this browser were not changed.
      </p>
      <nav aria-label="Recovery navigation" className="mt-6 flex flex-wrap gap-3 text-sm font-semibold">
        <Link
          href="/app"
          className="rounded-lg bg-[var(--accent)] px-4 py-2 text-white"
        >
          Open workspace
        </Link>
        <Link
          href="/status"
          className="rounded-lg border border-[var(--line)] px-4 py-2 hover:bg-[var(--accent-soft)]"
        >
          Stellar service status
        </Link>
        <Link
          href="/docs"
          className="rounded-lg border border-[var(--line)] px-4 py-2 hover:bg-[var(--accent-soft)]"
        >
          Documentation
        </Link>
        <Link
          href="/"
          className="rounded-lg border border-[var(--line)] px-4 py-2 hover:bg-[var(--accent-soft)]"
        >
          Home
        </Link>
      </nav>
    </main>
  );
}
