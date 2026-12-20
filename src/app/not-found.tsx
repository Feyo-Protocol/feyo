import Link from "next/link";

export const metadata = { title: "Page not found", robots: { index: false, follow: false } };

export default function NotFound() {
  return <main className="workspace-shell">
    <section className="workspace-card request-panel">
      <p className="card-kicker">404</p>
      <h1>Page not found</h1>
      <p>There is no page at this address. The link may be incomplete or out of date. No payment was made by opening it.</p>
      <ul className="not-found-links">
        <li><Link href="/app">Open the Testnet workspace</Link></li>
        <li><Link href="/app/requests">Create or open a payment request</Link></li>
        <li><Link href="/docs">Read the documentation</Link></li>
        <li><Link href="/">Go to the home page</Link></li>
      </ul>
      <p>If someone sent you a payment request or receipt link, ask them for the complete link.</p>
    </section>
  </main>;
}
