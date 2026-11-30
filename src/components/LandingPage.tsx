import Link from "next/link";
import { BrandMark } from "./BrandMark";
import { MarketingNav } from "./MarketingNav";
import { PaymentPreview } from "./PaymentPreview";
import { SectionHeading } from "./SectionHeading";

export function LandingPage() {
  return (
    <div className="landing-page">
      <MarketingNav />
      <main>
        <section className="hero-section">
          <div className="hero-grid-pattern" aria-hidden="true" />
          <div className="hero-content page-container">
            <div className="hero-copy">
              <p className="eyebrow eyebrow-accent"><span className="live-dot" /> Open source · Live on Stellar Testnet</p>
              <h1>Money should move at the speed of your product.</h1>
              <p className="hero-lede">Feyo makes Stellar payments explicit: check the recipient, review the exact unsigned transaction, and independently verify the result on the ledger — before anyone trusts a status.</p>
              <div className="hero-actions"><Link className="button button-accent" href="/app">Open the Testnet app <span aria-hidden="true">→</span></Link><Link className="text-link text-link-light" href="/docs/getting-started">Read the docs <span aria-hidden="true">↗</span></Link></div>
              <p className="hero-note">Testnet only · Nothing is signed or sent · Apache-2.0</p>
            </div>
            <PaymentPreview />
          </div>
          <div className="hero-bottom-line page-container"><span>For teams building the next financial layer</span><span className="hero-scroll-hint">Scroll to explore <span aria-hidden="true">↓</span></span></div>
        </section>

        <section id="live" className="section section-soft live-section" aria-labelledby="live-title">
          <div className="page-container">
            <p className="eyebrow eyebrow-accent"><span className="live-dot" /> Working today</p>
            <h2 id="live-title" className="live-title">What you can do on Stellar Testnet now.</h2>
            <div className="live-grid">
              <Link className="live-card" href="/app#balances"><span className="live-tag">Live</span><h3>Connect and read balances</h3><p>Connect Freighter on Testnet and read public XLM and issued-asset balances, with issuer identity kept.</p><span className="live-link">Open workspace →</span></Link>
              <Link className="live-card" href="/app#draft"><span className="live-tag">Live</span><h3>Check the recipient</h3><p>See whether a destination account exists and holds a trustline with the exact asset code and issuer.</p><span className="live-link">Try a recipient →</span></Link>
              <Link className="live-card" href="/app#draft"><span className="live-tag">Live</span><h3>Review an unsigned payment</h3><p>Build a time-bounded XLM transaction from live account and fee data, decode it, and confirm every field before any signature.</p><span className="live-link">Build a preview →</span></Link>
              <Link className="live-card" href="/app#verify"><span className="live-tag">Live</span><h3>Verify a payment on-chain</h3><p>Match a transaction hash against the exact source, destination, asset, issuer and amount you expected.</p><span className="live-link">Verify a hash →</span></Link>
            </div>
            <p className="live-note">Not yet available: wallet signing, submission, Mainnet, the public API, MCP tools and bank payouts. See the <Link href="/docs/roadmap">roadmap</Link>.</p>
          </div>
        </section>

        <section id="product" className="section section-light product-section">
          <div className="page-container"><SectionHeading eyebrow="The Feyo model" title="A payment rail you can reason about." copy="The surface stays simple for your users while the infrastructure stays explicit for your team." />
            <div className="model-grid"><article className="model-card model-card-featured"><span className="model-index">01</span><div className="model-graphic model-graphic-intent" aria-hidden="true"><span className="graphic-node node-one">Intent</span><span className="graphic-line" /><span className="graphic-node node-two">Policy</span><span className="graphic-line" /><span className="graphic-node node-three">Settle</span></div><h3>Start with intent</h3><p>Describe the payment before anything moves: who, how much, why, and under which permission.</p></article><article className="model-card"><span className="model-index">02</span><div className="model-graphic model-graphic-policy" aria-hidden="true"><span className="policy-ring" /><span className="policy-check">✓</span></div><h3>Keep control in the loop</h3><p>Separate a request from its authorization. Teams can define the boundaries that matter to them.</p></article><article className="model-card"><span className="model-index">03</span><div className="model-graphic model-graphic-verify" aria-hidden="true"><span className="verify-bar bar-one" /><span className="verify-bar bar-two" /><span className="verify-bar bar-three" /><span className="verify-point">✓</span></div><h3>Verify the outcome</h3><p>Make status a first-class part of the product, backed by an observable transaction trail.</p></article></div>
          </div>
        </section>

        <section className="section section-navy capabilities-section">
          <div className="page-container capabilities-layout"><SectionHeading eyebrow="One foundation, many flows" title="Built for the products around the payment." copy="Feyo is designed to give product teams a stable core they can shape into their own payment experiences." /><div className="capability-list"><article><span className="capability-number">01</span><div><h3>For product teams</h3><p>Build customer-facing payment flows without hiding the operational details your team needs to see.</p><Link href="/docs/architecture" className="text-link text-link-light">See the architecture ↗</Link></div></article><article><span className="capability-number">02</span><div><h3>For developers</h3><p>A focused API surface for creating payment intents, applying permission policies, and checking status.</p><Link href="/docs/api" className="text-link text-link-light">Explore the API direction ↗</Link></div></article><article><span className="capability-number">03</span><div><h3>For AI agents</h3><p>Give agents a structured way to request actions while keeping authorization visible and bounded.</p><Link href="/docs/mcp" className="text-link text-link-light">Read about MCP ↗</Link></div></article></div></div>
        </section>

        <section className="section section-light network-section"><div className="page-container network-layout"><div className="network-orb" aria-hidden="true"><div className="orb-core">S</div><span className="orb-ring ring-one" /><span className="orb-ring ring-two" /><span className="orb-dot dot-one" /><span className="orb-dot dot-two" /><span className="orb-dot dot-three" /></div><div><SectionHeading eyebrow="The network underneath" title="Stellar-native. Product-minded." copy="Feyo is built on Stellar for fast, low-cost settlement and a straightforward transaction model. The read-only Testnet integration is live; signing, submission and Mainnet settlement are not." /><div className="network-facts"><div><strong>Testnet</strong><span>Live, read-only</span></div><div><strong>USDC</strong><span>Stablecoin focus</span></div><div><strong>Apache-2.0</strong><span>Open source</span></div></div><Link href="/docs/stellar" className="text-link">Understand the Stellar layer ↗</Link></div></div></section>

        <section id="developers" className="section section-soft developer-section"><div className="page-container developer-layout"><div><SectionHeading eyebrow="For developers and agents" title="The interface is the product." copy="Today the building blocks are typed TypeScript modules in the repository, tested against Testnet fixtures. A public API and MCP server are planned on top of them." /><div className="developer-links"><Link href="/docs/api"><span className="developer-link-icon">⌘</span><span><b>Developer API</b><small>Payment intents and verifiable status</small></span><span>↗</span></Link><Link href="/docs/mcp"><span className="developer-link-icon">∷</span><span><b>MCP server</b><small>Permissioned tools for AI workflows</small></span><span>↗</span></Link></div></div><div className="code-card"><div className="code-card-top"><span>src/lib/stellar</span><span>in the repo</span></div><pre><code><span className="code-purple">const</span> preview = <span className="code-purple">await</span> <span className="code-yellow">buildUnsignedTestnetPaymentPreview</span>({`\n`}  source, draftIntent{`\n`});{`\n`}preview.ok &amp;&amp; preview.preview.signed; <span className="code-blue">{"// false"}</span>{`\n`}{`\n`}<span className="code-purple">const</span> result = <span className="code-purple">await</span> <span className="code-yellow">verifyTestnetPaymentWithTimeout</span>({'{'}{`\n`}  network: <span className="code-green">&apos;testnet&apos;</span>, transactionHash,{`\n`}  source, destination, amountStroops, asset{`\n`}{'}'});{`\n`}result.status; <span className="code-blue">{"// 'verified' only on an exact ledger match"}</span></code></pre><div className="code-card-foot"><span className="code-status-dot code-status-live" /> Implemented · Testnet only · <a href="https://github.com/Feyo-Protocol/feyo/tree/main/src/lib/stellar" target="_blank" rel="noreferrer">View source ↗</a></div></div></div></section>

        <section className="section open-source-section"><div className="page-container open-source-card"><div className="open-source-mark" aria-hidden="true">✳</div><div><p className="eyebrow">Open by default</p><h2>Build the rail with us.</h2><p>Feyo is independent, open source, and shaped in public. Read the docs, inspect the code, or bring a thoughtful issue to the conversation.</p><div className="open-source-actions"><a className="button button-dark" href="https://github.com/Feyo-Protocol/feyo" target="_blank" rel="noreferrer">View on GitHub <span aria-hidden="true">↗</span></a><Link className="text-link" href="/docs/contributing">Contributing guide ↗</Link></div></div></div></section>
      </main>
      <footer className="marketing-footer"><div className="page-container footer-main"><BrandMark light /><div className="footer-links"><div><span>Explore</span><Link href="/docs">Documentation</Link><Link href="/docs/roadmap">Roadmap</Link></div><div><span>Project</span><a href="https://github.com/Feyo-Protocol/feyo" target="_blank" rel="noreferrer">GitHub ↗</a><Link href="/docs/contributing">Contribute</Link></div><div><span>Legal</span><a href="https://github.com/Feyo-Protocol/feyo/blob/main/LICENSE" target="_blank" rel="noreferrer">Apache 2.0</a><a href="https://github.com/Feyo-Protocol/feyo/blob/main/SECURITY.md" target="_blank" rel="noreferrer">Security</a></div></div></div><div className="page-container footer-bottom"><span>© 2026 Feyo Protocol</span><span>Payments with a point of view.</span></div></footer>
    </div>
  );
}
