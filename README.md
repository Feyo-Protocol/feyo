# Feyo

Feyo is an independent, open-source Stellar payments project building non-custodial payment infrastructure for web applications, developers, and eventually AI agents. The current code supports native XLM and exact issued-asset payments on **Stellar Testnet**. Only the native-XLM path has a recorded real-wallet transfer; no specific issued asset is endorsed as a stablecoin.

Integrating payments requires clear authorization, precise asset and amount handling, and trustworthy settlement status. Feyo makes those boundaries explicit in a Testnet workspace that can prepare, sign, submit, and independently verify a classic payment.

**Current scope:** an early-stage Stellar Testnet application with account checks, local payment preparation, user-approved wallet signing and a separate, exact-envelope submission action with independent ledger verification. The issued-asset path has fixture and automated Testnet coverage and needs a real-wallet Testnet smoke test and security review. Mainnet settlement, a public payment API, MCP payment tools, and Nigerian bank payouts are **not implemented**.

[Open the deployed Testnet workspace](https://feyo-silk.vercel.app/app) · [Read the product documentation](https://feyo-silk.vercel.app/docs) · [Inspect a Feyo-submitted Testnet payment](https://horizon-testnet.stellar.org/transactions/848ce36bcad62fe88cb9f25dd078a1789b43673b4f4c38e5828f034095f55908)

## Try a payment request

1. Open the [deployed request creator](https://feyo-silk.vercel.app/app/requests), enter a public Testnet recipient address and an exact XLM amount, then create a link. No wallet is needed for this step.
2. Open the link in another tab. Check the full recipient and amount, then select **Use request details**. Opening or importing the link sends no funds.
3. To continue, connect a dedicated funded Testnet wallet and create a local draft. Review the preview, approve signing in the wallet, submit separately and check the exact transaction hash. See the [walkthrough](src/app/docs/payment-requests/page.mdx).

Requests are reusable and do not authenticate a merchant or track a unique invoice. Check earlier payments before paying again. For feedback, describe the step that was unclear and the expected result in a [bug report](https://github.com/Feyo-Protocol/feyo/issues/new?template=bug_report.yml); never include secrets or signed XDR.

**Branch verification:** [Live payment checks](docs/LIVE_PAYMENTS.md) exercised XLM and a test asset using temporary signers. The [local MCP server](packages/mcp-server/README.md) exposes six read-only tools. Receipt links disclose both addresses and require a fresh ledger check. See the [wallet guide](src/wallet/README.md) for experimental Scopuly support and the outstanding manual check.

**Release evidence:** [issued-asset implementation #59](https://github.com/Feyo-Protocol/feyo/pull/59) and [payment requests #61](https://github.com/Feyo-Protocol/feyo/pull/61) merged on 2026-12-12. [Merged-main CI](https://github.com/Feyo-Protocol/feyo/actions/runs/48936625909) passed 165 deterministic tests and 62 browser tests. The deployed request creator/review/import flow was observed without signing or submitting; it is not a funded request-flow test. [Independent review and live Testnet validation](https://github.com/Feyo-Protocol/feyo/issues/63) remain open.

## What works today

- Connect a wallet on Stellar Testnet, with account and network change handling and recoverable connection errors.
- Read public XLM and issued-asset balances from Testnet Horizon, preserving asset issuer identity. The #99 follow-up supports limited native-only RPC fallback, explicit recipient/preview trustlines, and separate provider/ledger observations on transport failure, timeout or HTTP 5xx. Signing, submission and verification still require Horizon.
- Validate payment drafts with exact decimal amounts, recipient addresses, and asset details; create and clear local drafts without signing or submission.
- Independently verify a known Testnet transaction hash against the expected source, destination, exact amount, asset and issuer in the read-only workspace.
- Inspect a destination account and exact issued-asset trustline through a non-blocking, read-only Testnet preflight; authorization and limit data are observations, not payment guarantees.
- Review a native-XLM or exact issued-asset unsigned payment, explicitly sign it with the selected wallet, save the exact signed attempt locally, then deliberately submit that same Testnet envelope. Issued assets require exact code/issuer identity, authorized trustlines, source balance and destination capacity checks at preview and before submission. Destinations advertising a required memo are refused because this milestone has no memo support. A signature or Horizon HTTP response is not verified settlement.
- Resume a saved attempt after reload, check its original transaction hash, and retry only the identical signed envelope when still valid. Verified status requires independently retrieved matching transaction and operation evidence.
- View a local Testnet receipt only after independent payment verification. Copy a shareable text version with shortened displayed wallet addresses and an explicit warning that its full transaction hash remains linkable on-chain.
- Browse responsive MDX documentation with navigation and search.
- Walk through a clearly labeled, offline `/learn/practice` simulation. Its pretend wallet and ledger never access a real wallet, network, or browser storage.
- Use standalone read-only [Go](packages/verifier-go/README.md) and [PHP](packages/verifier-php/README.md) Testnet payment verifiers, or run the [multi-account webhook watcher](packages/webhook-watcher/README.md). These repository packages do not sign or submit payments.

Wallet session state and drafts stay in memory and clear on page reload. A signed payment attempt is stored in this browser until its ledger result is resolved and you clear it. Disconnect resets the local wallet session; extension permissions remain managed in the wallet.

### Evidence from the deployed flow

On 2026-12-04, a user reviewed and signed a native-XLM payment in the wallet, then separately submitted it through Feyo. [Stellar Testnet Horizon reports the transaction as successful](https://horizon-testnet.stellar.org/transactions/848ce36bcad62fe88cb9f25dd078a1789b43673b4f4c38e5828f034095f55908), and [its payment operation](https://horizon-testnet.stellar.org/transactions/848ce36bcad62fe88cb9f25dd078a1789b43673b4f4c38e5828f034095f55908/operations) matches the intended source, destination, and exact **0.1000000 XLM** amount. The user reported **Verified · Testnet** in Feyo. This is one real-wallet Testnet smoke test, with public ledger evidence; it does not establish an issued-asset transfer, broad failure-path coverage, an independent security review, or Mainnet readiness. The implementation is in [PR #50](https://github.com/Feyo-Protocol/feyo/pull/50); the [merged-main CI run](https://github.com/Feyo-Protocol/feyo/actions/runs/47326173348) passed.

## Feature status

**Deployed payment requests — [PR #61](https://github.com/Feyo-Protocol/feyo/pull/61):** `/app/requests` creates reusable Testnet XLM payment links. Payers inspect the recipient and exact amount before importing them into the existing draft flow. The request flow has no merchant authentication or invoice tracking, and its request journey has no recorded real-wallet transfer yet. See the [request walkthrough](src/app/docs/payment-requests/page.mdx). Issued-asset PR #59 merged on 2026-12-12; its real-wallet smoke test and independent security review remain outstanding.

| Area | Status | Scope |
| --- | --- | --- |
| Testnet workspace and wallet connection | Implemented | Public address access; unsupported networks rejected |
| Account balances and payment drafts | Implemented | Read-only balances; validated session-only drafts with select and clear (PR #40); drafts themselves never send funds |
| Recipient account and asset readiness | Implemented | Deployed read-only Testnet account/trustline preflight (PR #33); observations, not payment guarantees |
| Unsigned payment preview | Implemented | Native XLM deployed (PR #35); Issue #58 adds exact issued-asset code/issuer and trustline checks |
| Wallet signing authorization | Implemented; second wallet experimental | Explicit approval of a reviewed Testnet envelope; real Scopuly extension validation remains open |
| Controlled Testnet submission | Native XLM deployed and smoke-tested; issued asset tested with a temporary Testnet signer | Signed envelope persisted before a separate submit click; exact-hash recovery and independent ledger verification; one genuine 0.1 XLM Testnet transfer observed on 2026-12-04 |
| Testnet transaction verification | Implemented | Deployed read-only exact-match lookup UI; independent of signing and submission |
| Verified Testnet receipts | Implemented | Local evidence-backed receipt and user-controlled redacted copy; no server storage or proof of off-chain delivery |
| Telegram read-only bot | Implemented locally | `/watch`, `/unwatch` and `/request` use memory-only fake/real-Testnet reads; live Telegram chat remains unverified |
| MDX docs, search, and CI checks | Implemented | Developer documentation and automated validation |
| Authorization model and execution contracts | In progress | Product and interface design, not an execution service |
| Stellar transaction lifecycle | In progress | Native-XLM lifecycle has live Testnet evidence; issued-asset lifecycle has automated Testnet coverage, with no real-wallet transfer yet |
| Public payment API and MCP payment execution | Planned | Developer and agent integrations |
| Nigerian bank payouts | Planned | Requires regulated providers and reviewed integrations |

## Local setup

Requires Git, **Node.js 22.13 or newer**, and npm. The locked Stellar SDK requires Node.js 22.12+, and the complete locked dependency graph is supported on Node.js 22.13+. CI and `.nvmrc` use Node.js 22.23.3. Use `npm ci` to install the versions recorded in the lockfile.

```bash
git clone https://github.com/Feyo-Protocol/feyo.git
cd feyo
npm ci
npm run dev
```

Open the [Testnet workspace](http://localhost:3000/app) or [documentation](http://localhost:3000/docs). No environment variables, API keys, or database setup are required for the current workspace. Wallet connection requires the browser extension; balance reads and transaction verification require internet access to Stellar Testnet Horizon.

### Varial (formerly Freighter) on Testnet

1. Install the browser extension from the official [Varial website](https://varialwallet.com/) and create a dedicated test account in the wallet.
2. In the wallet's network settings or network selector, select **Testnet** (sometimes labeled **Test Net**). Feyo requires the passphrase `Test SDF Network ; September 2015` and rejects Mainnet connections.
3. Fund the account with test XLM using [Stellar Friendbot](https://github.com/stellar/friendbot#api-usage): open `https://friendbot.stellar.org/?addr=YOUR_PUBLIC_ADDRESS`, replacing `YOUR_PUBLIC_ADDRESS` with your wallet's `G...` public address. Test assets have no monetary value; never enter a secret key or recovery phrase into Feyo or Friendbot.
4. Open the local workspace, select **Connect Freighter**, and approve address access in the extension. The current UI and `@stellar/freighter-api` integration retain the Freighter name.
5. Confirm that public balances load, then enter a recipient public address and amount to create a local draft. An unfunded account shows **Account not funded**; fund it and refresh balances. A draft does not authorize or send a payment.
6. Build an XLM preview, inspect its full destination, amount, fee and expiry, confirm review, and approve the exact envelope in Freighter. The app saves the signed attempt in this browser before it offers submission.
7. Choose **Submit signed payment** separately. If the result is uncertain, use **Check exact hash**; an explicit retry sends only the same saved signed envelope while it remains valid. Clear the local attempt only after independent verification, a confirmed ledger failure or evidence that the envelope expired without appearing in the ledger. Use a dedicated test account and a small Testnet amount.

## Testing and builds

Run the same checks used by the repository CI, followed by a whitespace check:

```bash
npm run lint
npm run docs:check
npm run docs:search:check
npm test
npm run test:coverage  # Optional coverage report
npx next typegen
npx tsc --noEmit
npm run build
npm run test:browser:install
npm run test:browser
git diff --check
```

The default suite is deterministic and makes no live Horizon calls. An opt-in observation check can verify a genuine public Testnet payment by setting `FEYO_LIVE_TESTNET_VERIFY=1` plus `FEYO_TESTNET_TRANSACTION_HASH`, `FEYO_TESTNET_SOURCE`, `FEYO_TESTNET_DESTINATION`, and `FEYO_TESTNET_AMOUNT`, then running `npm run test:live:testnet`. For an issued asset, also set `FEYO_TESTNET_ASSET_TYPE=issued`, `FEYO_TESTNET_ASSET_CODE`, and `FEYO_TESTNET_ASSET_ISSUER`. These values are public ledger data; never provide a secret key or recovery phrase.

The [real-wallet Testnet smoke checklist](docs/TESTNET_SUBMISSION_SMOKE.md) records the evidence required for payment claims. One native-XLM transfer was verified against independent Testnet ledger evidence on 2026-12-04. The opt-in live check also builds a local receipt from that public evidence; this does not establish Mainnet readiness or cover every wallet/browser failure path.

Tests use Node's built-in runner, including server-rendered React components, plus a locked Playwright browser runner. They cover wallet behavior, balance handling, independent payment verification, payment intent validation, payment status rendering, SEO/robots/sitemap policies, presentation components, documentation, keyboard navigation, verification-form accessibility, mobile navigation, cancellation, and overflow. No live wallet, network, credentials, or funds are needed for CI; Horizon and wallet behavior use deterministic injected fixtures. Run the browser install once after `npm ci`, then run browser tests after the production build. To serve the production build locally, run `npm start` after `npm run build`.

## Public URL, sitemap, and social previews

Set `NEXT_PUBLIC_SITE_URL` to your **actual HTTPS origin** when deploying publicly (for example, `https://your-own-host.example`). Provide an origin only, with no path, query string, credentials, or guessed production domain. This configures absolute metadata, canonical URLs, and the sitemap.

If the variable is missing or invalid, the metadata base falls back to `http://localhost:3000` **only for local development** and `/robots.txt` disallows indexing. Preview deployments (`VERCEL_ENV=preview`) are also non-indexable. Once the actual HTTPS origin is configured, `/sitemap.xml` lists public landing and documentation pages; the Testnet-only `/app` workspace is excluded from the sitemap, blocked by robots, and marked `noindex`.

The generated `/opengraph-image` describes Testnet payment requests, wallet approval and verified receipts, with an explicit test-asset boundary. Run `npm test` for offline SEO policy regression tests.

## Architecture and repository layout

The application uses Next.js App Router, React, TypeScript, Tailwind CSS, and MDX. The browser workspace connects through an isolated wallet adapter for public account and network access, fetches account data from Testnet Horizon, validates drafts locally, and submits a reviewed classic-payment envelope directly to Testnet Horizon after wallet authorization. There is no deployed payment backend in this repository. See the [issued-asset walkthrough and in-repository integration example](src/app/docs/issued-assets/page.mdx).

```text
src/app/app/           Testnet workspace UI
src/app/docs/          MDX pages, docs layout, and search
src/components/        Shared UI, wallet connection, and payment status
src/wallet/            Testnet wallet connection and explicit signing adapter
src/lib/stellar/       Testnet identity, balances, recipient readiness, and payment verification
src/lib/payments/      Exact-decimal amounts and payment intent validation
src/mdx-components.tsx Shared MDX component mapping
tests/                 Unit and component tests
scripts/               Documentation link and search-index checks
.github/               CI workflows and contribution templates
```

Authorization, signing, submission, and settlement verification are separate design boundaries, described in the [architecture documentation](src/app/docs/architecture/page.mdx).

**Long-term project planning:** [Living engineering roadmap](docs/PRODUCT_ROADMAP.md) · [Architecture decisions](docs/ARCHITECTURE_DECISIONS.md) · [Maintainer playbook](docs/MAINTAINER_PLAYBOOK.md) · [Current project handoff](docs/PROJECT_HANDOFF.md).

Feyo is maintained independently of any external rewards cycle. The product roadmap is flexible and guided by safety, user needs and ecosystem feedback.

## Documentation and roadmap

These links open the MDX sources on GitHub; run the app to browse the rendered documentation at `/docs`.

- [Documentation overview](src/app/docs/page.mdx) and [getting started](src/app/docs/getting-started/page.mdx)
- [Stellar integration](src/app/docs/stellar/page.mdx) and [payment intent model](src/app/docs/payments/page.mdx)
- [Planned API](src/app/docs/api/page.mdx) and [local read-only MCP server](src/app/docs/mcp/page.mdx)
- [Product roadmap](src/app/docs/roadmap/page.mdx) and [contributing guide](src/app/docs/contributing/page.mdx)
- [Open GitHub issues](https://github.com/Feyo-Protocol/feyo/issues?q=is%3Aissue%20state%3Aopen)

The roadmap moves from the current Testnet foundation toward permissioned execution, verifiable transaction status, developer and agent interfaces, and provider-backed payouts. Future work has no committed release dates; consult the roadmap and issues for scope and progress.

## Contributing

Developers of all experience levels are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md), then browse open issues or report a reproducible bug. Discuss large or architectural changes in an issue before implementation.

Fork the repository, create a focused branch, and make a small, reviewable change. Run the checks above and open a pull request explaining the problem, resulting behavior, and verification. Include tests for behavior changes and keep documentation clear about implemented and planned capabilities.

## Security and non-custodial design

Feyo's wallet adapter requests public account access and, only after explicit review and a separate user action, a Testnet signature through Freighter. The application never requests or stores private keys or recovery phrases. It saves the signed envelope and original transaction hash in this browser before a separate submission action. Signed XDR is a bearer authorization until expiry: use a private browser profile, keep the device secure, and clear resolved attempts. Public account addresses and hashes are sent to Testnet Horizon for account checks, submission and independent evidence.

The design keeps authorization, wallet signing, execution, and verification separate. Asset identity includes the issuer, amounts use exact decimal handling, and a local draft, signature, or reported submission must never be treated as settlement evidence. Verified UI state requires opaque evidence produced by the Testnet verifier; copying or deserializing verification-shaped flags does not preserve that trust. Future payment integrations require explicit permissions, review, and tests.

Report vulnerabilities privately using the process in [SECURITY.md](SECURITY.md); do not include credentials or user data in public issues.

## License

Feyo is licensed under [Apache-2.0](LICENSE).
