"use client";
import Link from "next/link";
import { useLocale } from "./LocaleProvider";
import { BrandMark } from "./BrandMark";
import { MarketingNav } from "./MarketingNav";
import "./landing.css";

const FEATURE_GROUPS = [
  { name: "Pay", items: [
    ["Send a payment", "XLM or any issued asset, with recipient checks.", "/app#draft"],
    ["Batch payouts", "Pay up to 100 people from one CSV file.", "/app/batch"],
    ["Path payments", "Pay in one asset, deliver another.", "/app#more-tools"],
    ["Shared accounts", "Collect signatures from several signers.", "/app#send"],
    ["Refundable payments", "Take a payment back if nobody claims it.", "/app#more-tools"],
  ] },
  { name: "Get paid", items: [
    ["Payment requests", "Links and QR codes for an exact amount.", "/app/requests"],
    ["Invoices", "Line items customers can open and print.", "/app/invoice"],
    ["Sales counter", "A fast checkout screen for a market stall.", "/app/counter"],
    ["Split a bill", "One request link for each person.", "/app/split"],
    ["Live alerts", "Know when a payment arrives.", "/app#track"],
  ] },
  { name: "Check", items: [
    ["Verify a payment", "Match a hash to the exact payment you expected.", "/app#verify"],
    ["Receipt links", "Receipts that check the ledger when opened.", "/app/receipt"],
    ["Transaction inspector", "Any transaction explained before you sign.", "/app/inspect"],
    ["Asset explorer", "Compare issuers before you trust an asset.", "/app/assets"],
    ["Service status", "See whether Stellar Testnet is working.", "/app/status"],
  ] },
  { name: "Your account", items: [
    ["Activity", "Your history in plain language.", "/app/activity"],
    ["Statements", "Every balance change, reconciled.", "/app#more-tools"],
    ["Security checkup", "Signers, thresholds and flags explained.", "/app#account"],
    ["Watch accounts", "Follow accounts without a wallet.", "/app/watch"],
    ["Privacy and backups", "Hide amounts and export encrypted backups.", "/app/privacy"],
  ] },
] as const;

const FLOW_STEPS = [
  ["Prepare", "Enter who to pay and how much. Feyo checks the address, the account and the asset."],
  ["Review", "See the exact transaction before it is signed: amount, fee and time limit."],
  ["Sign", "Approve it in your own wallet. Feyo never sees or stores your keys."],
  ["Submit", "Send it with one click. A saved attempt stops you paying twice."],
  ["Verify", "Feyo reads the ledger and confirms the exact payment, or says it could not check."],
] as const;

const PACKAGES = [
  ["Payment verifier", "TypeScript, Python, PHP and Go", "packages/verifier"],
  ["Checkout kit", "Request links, a pay button and React", "packages/checkout"],
  ["Verify server", "One HTTP call from any language", "packages/verify-server"],
  ["Webhook watcher", "Signed messages for new payments", "packages/webhook-watcher"],
  ["MCP server", "Read-only payment tools for AI agents", "packages/mcp-server"],
  ["Command line", "Verify, inspect and check balances", "packages/cli"],
  ["GitHub Action", "Check Testnet payments in CI", "packages/github-action"],
  ["Browser extension", "Check addresses and links before paying", "packages/browser-extension"],
  ["Telegram bot", "Check receipts inside a chat", "packages/telegram-bot"],
  ["Discord bot", "Check payments and create requests", "packages/discord-bot"],
  ["WordPress plugin", "Payment requests on any page", "packages/wordpress-plugin"],
  ["Demo shop", "A server that decides when an order is paid", "examples/demo-shop"],
] as const;

const WORKS_WITH = ["Stellar", "Freighter", "Scopuly", "Soroban", "SEP-7", "SEP-10", "SEP-24", "MCP"] as const;
const GITHUB = "https://github.com/Feyo-Protocol/feyo";
/** Decorative QR-like pattern for the request tile; it encodes nothing. */
const QR_SIZE = 21;
const QR_CELLS = Array.from({ length: QR_SIZE * QR_SIZE }, (_, i) => {
  const r = Math.floor(i / QR_SIZE), c = i % QR_SIZE;
  for (const [fr, fc] of [[0, 0], [0, QR_SIZE - 7], [QR_SIZE - 7, 0]]) {
    if (r >= fr && r < fr + 7 && c >= fc && c < fc + 7) { const y = r - fr, x = c - fc; return y === 0 || y === 6 || x === 0 || x === 6 || (y >= 2 && y <= 4 && x >= 2 && x <= 4); }
    if (r >= fr - 1 && r <= fr + 7 && c >= fc - 1 && c <= fc + 7) return false;
  }
  return ((r * 31 + c * 17 + r * c * 7) % 11) < 5;
});

function ProductFrame() {
  return (
    <figure className="lp-frame" aria-label="Example of the payment review screen">
      <div className="lp-frame-bar"><span /><span /><span /><em>feyo · Testnet workspace</em></div>
      <div className="lp-frame-body">
        <p className="lp-frame-kicker">Review before you sign</p>
        <div className="lp-frame-amount"><strong>25.00</strong><span>USDC</span></div>
        <dl className="lp-frame-rows">
          <div><dt>To</dt><dd><code>GCEZ…674JZ</code> <small>Saved: Ada</small></dd></div>
          <div><dt>Network fee</dt><dd>0.00001 XLM</dd></div>
          <div><dt>Valid for</dt><dd>5 minutes</dd></div>
        </dl>
        <ul className="lp-frame-checks">
          <li className="ok">Recipient account exists</li>
          <li className="ok">Recipient trusts this exact USDC issuer</li>
          <li className="ok">You have enough balance after reserves</li>
        </ul>
        <div className="lp-frame-action"><span>Sign in Freighter</span><small>Then submit with a separate click</small></div>
      </div>
      <figcaption>Sample Testnet values. Test assets have no real value.</figcaption>
    </figure>
  );
}

export function LandingPage() {
  const { t } = useLocale();
  return (
    <div className="landing-page lp">
      <MarketingNav />
      <main>
        <section className="lp-hero lp-container">
          <div className="lp-hero-copy">
            <p className="lp-badge"><span aria-hidden="true" /> Open source · Live on Stellar Testnet</p>
            <h1>{t("hero")} <span className="lp-muted">{t("heroMuted")}</span></h1>
            <p className="lp-lede">{t("heroCopy")}</p>
            <div className="lp-actions">
              <Link className="lp-button lp-button-dark" href="/app">{t("testnetApp")}</Link>
              <Link className="lp-button lp-button-light" href="/docs">{t("readDocs")}</Link>
            </div>
            <p className="lp-note">{t("heroNote")} · <Link href="/learn/practice">Practise without a wallet</Link></p>
          </div>
          <ProductFrame />
        </section>

        <section className="lp-works lp-container" aria-label="Works with">
          <p>Works with</p>
          <div className="lp-marquee">
            <ul>{WORKS_WITH.map((name) => <li key={name}>{name}</li>)}</ul>
            <ul aria-hidden="true">{WORKS_WITH.map((name) => <li key={name}>{name}</li>)}</ul>
          </div>
        </section>

        <section id="features" className="lp-section lp-container" aria-labelledby="features-title">
          <h2 id="features-title">Everything around a payment, <span className="lp-muted">in one place.</span></h2>
          <p className="lp-section-lede">Each tool runs in your browser. You sign only in your own wallet, and every result is checked against the ledger.</p>
          <div className="lp-bento">
            <Link className="lp-tile lp-tile-wide" href="/app/requests">
              <div className="lp-tile-art lp-art-request" aria-hidden="true"><div className="lp-qr">{QR_CELLS.map((on, i) => <i key={i} className={on ? "on" : undefined} />)}</div><div><small>Payment request</small><strong>25.00 USDC</strong><span>To Ada · expires in 24 hours</span><em>Copy link</em></div></div>
              <h3>Get paid with a link or QR code</h3><p>Ask for an exact amount in XLM or any asset. The payer reviews it and signs in their own wallet.</p>
            </Link>
            <Link className="lp-tile" href="/app#verify">
              <div className="lp-tile-art lp-art-verify" aria-hidden="true"><span className="lp-verified">✓ Verified</span><code>a3f9…c21e</code><small>Exact ledger match · 25.00 USDC</small></div>
              <h3>Prove every payment</h3><p>Match a transaction hash to the exact payment you expected, straight from the ledger.</p>
            </Link>
            <Link className="lp-tile" href="/app/batch">
              <div className="lp-tile-art lp-art-batch" aria-hidden="true">{[["Ada", "40.00"], ["Kofi", "25.50"], ["Mei", "12.00"]].map(([name, amount]) => <div key={name}><span>{name}</span><b>{amount} XLM</b><i>✓</i></div>)}<small>98 more rows · one signature</small></div>
              <h3>Pay a hundred people at once</h3><p>Upload a CSV, check every row, and sign once.</p>
            </Link>
            <Link className="lp-tile" href="/app/invoice">
              <div className="lp-tile-art lp-art-invoice" aria-hidden="true"><div><span>Design work</span><b>120.00</b></div><div><span>Hosting</span><b>30.00</b></div><div className="total"><span>Total</span><b>150.00 USDC</b></div></div>
              <h3>Send invoices</h3><p>Line items your customer can open, print and pay.</p>
            </Link>
            <Link className="lp-tile" href="/app/inspect">
              <div className="lp-tile-art lp-art-inspect" aria-hidden="true"><small>Before you sign</small><p><b>Payment</b> 25 USDC → GCEZ…674JZ</p><p><b>Fee</b> 0.00001 XLM</p><p><b>Valid</b> until 10:05</p></div>
              <h3>Understand any transaction</h3><p>Paste a transaction and read what it does in plain words.</p>
            </Link>
            <Link className="lp-tile lp-tile-full" href="/docs/mcp">
              <div className="lp-tile-art lp-art-agent" aria-hidden="true"><p className="you">Did Ada pay invoice 1042?</p><p className="bot">Yes. 150.00 USDC arrived at 10:02 and matches the invoice exactly. <code>verify_testnet_payment</code></p></div>
              <h3>Let AI agents check payments</h3><p>Read-only MCP tools let an assistant verify payments and explain transactions. It can never sign or send.</p>
            </Link>
          </div>
          <h3 className="lp-more-title">Plus everything else you need</h3>
          <div className="lp-features">
            {FEATURE_GROUPS.map((group) => (
              <section key={group.name} aria-label={group.name}>
                <h3>{group.name}</h3>
                <ul>{group.items.map(([name, text, href]) => <li key={name}><Link href={href}><b>{name}</b><span>{text}</span></Link></li>)}</ul>
              </section>
            ))}
          </div>
        </section>

        <section id="product" className="lp-band" aria-labelledby="flow-title">
          <div className="lp-container">
            <h2 id="flow-title">From draft to verified <span className="lp-muted">in five steps.</span></h2>
            <ol className="lp-steps">{FLOW_STEPS.map(([name, text], index) => <li key={name}><span>{index + 1}</span><h3>{name}</h3><p>{text}</p></li>)}</ol>
          </div>
        </section>

        <section id="developers" className="lp-section lp-container" aria-labelledby="developers-title">
          <div className="lp-dev">
            <div>
              <h2 id="developers-title">Built for developers. <span className="lp-muted">Ready for AI agents.</span></h2>
              <p className="lp-section-lede">Use the same checks as the app in your own code, or give an AI agent read-only payment tools through MCP.</p>
              <div className="lp-actions"><Link className="lp-button lp-button-dark" href="/docs/playground">Try the playground</Link><Link className="lp-button lp-button-light" href="/docs/api">Developer docs</Link></div>
            </div>
            <div className="lp-code"><div className="lp-code-top"><span>verify.mjs</span><span>@feyo/testnet-payment-verifier</span></div><pre><code><i>const</i> prepared = <b>prepareTestnetPaymentVerification</b>({"{"}{`\n`}  transactionHash, source, destination,{`\n`}  amount: <u>&quot;12.5&quot;</u>, assetType: <u>&quot;native&quot;</u>,{`\n`}{"}"});{`\n`}{`\n`}<i>const</i> result = <i>await</i> <b>verifyTestnetPaymentWithTimeout</b>({`\n`}  prepared.expected,{`\n`}  {"{"} client: <b>createTestnetHorizonVerificationClient</b>() {"}"}{`\n`});{`\n`}{`\n`}result.status; <s>{"// \"verified\" only on an exact ledger match"}</s></code></pre></div>
          </div>
          <ul className="lp-packages">{PACKAGES.map(([name, text, path]) => <li key={name}><a href={`${GITHUB}/tree/main/${path}`} target="_blank" rel="noreferrer"><b>{name}</b><span>{text}</span></a></li>)}</ul>
        </section>

        <section className="lp-cta lp-container" aria-labelledby="cta-title">
          <h2 id="cta-title">Try a payment in minutes. <span className="lp-muted">No real money needed.</span></h2>
          <p>Connect a Testnet wallet, get free test XLM, and send your first checked payment.</p>
          <div className="lp-actions lp-actions-center"><Link className="lp-button lp-button-dark" href="/app">Open the app</Link><a className="lp-button lp-button-light" href={GITHUB} target="_blank" rel="noreferrer">Star on GitHub</a></div>
        </section>
      </main>
      <footer className="lp-footer"><div className="lp-container lp-footer-main"><div><BrandMark /><p>Open-source payments on Stellar.</p></div><nav aria-label="Footer"><div><span>Product</span><Link href="/app">Open the app</Link><Link href="/learn/practice">Practice mode</Link><Link href="/app/status">Service status</Link></div><div><span>Developers</span><Link href="/docs">Documentation</Link><Link href="/docs/playground">Playground</Link><Link href="/docs/mcp">MCP server</Link></div><div><span>Project</span><a href={GITHUB} target="_blank" rel="noreferrer">GitHub</a><Link href="/docs/contributing">Contribute</Link><Link href="/docs/roadmap">Roadmap</Link></div><div><span>Legal</span><a href={`${GITHUB}/blob/main/LICENSE`} target="_blank" rel="noreferrer">Apache 2.0</a><a href={`${GITHUB}/blob/main/SECURITY.md`} target="_blank" rel="noreferrer">Security</a></div></nav></div><div className="lp-container lp-footer-bottom"><span>© 2026 Feyo Protocol</span><span>Stellar Testnet only. Test assets have no real value.</span></div></footer>
    </div>
  );
}
