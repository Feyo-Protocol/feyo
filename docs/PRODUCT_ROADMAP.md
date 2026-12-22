# Feyo — living product and ecosystem roadmap

**Original PR #186 integration (2026-12-22):** classic text/ID memos, spendable-XLM reserve/liability checks, preview countdown and private local history are integrated with the account-creation/tracking milestone on the contributor's branch. Merge is maintainer-authorized with advisory CI; this is not a live-wallet or deployment observation. Existing attempt formats and distinct operation verification are preserved. See [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md).

**PR #183 review (2026-12-22):** automatic read-only exact-hash tracking, explicitly accepted SEP-2 resolution, separate trustline authorization and explicit native-XLM account creation are implemented on the contributor branch with remote maintainer corrections and new regression fixtures. The maintainer subsequently made CI advisory and merged original #183; see the handoff for actual results and explicit acceptance. These are not deployed or real-wallet smoke observations; see [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md).

**Merged PR #180 (2026-12-21):** recipient CSV/groups (#152), dark workspace/accessibility scans (#153), error boundaries/service status (#154), and checked package artifacts/API reference (#155). All four original constituent PRs are also marked merged, with contributor history preserved. Required exact-head CI and 304 browser tests passed; the separate package workflow produced checked artifacts and SHA256SUMS after the maintainer accepted an upstream run instead of a fork run. Deployment and live-wallet evidence remain separate; see [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md).

**In PR #143 (2026-12-19):** read-only self-hosted Telegram checking, connected-account Testnet funding, an evidence-driven first-payment checklist, a plain-address receive page, opt-in live incoming alerts with polling and tab handover, cross-engine checks and measured first-load JavaScript budgets. These are local reviewed implementations pending final checks/merge; the real Telegram chat remains expressly deferred/unperformed. Page-weight measurements and limits are in [PAGE_WEIGHT.md](PAGE_WEIGHT.md). No custody, automatic payment or Mainnet scope is added.

**Status:** Directional roadmap, not a fixed-date release commitment.  
**Last reviewed:** 2026-12-22.<br />
**Maintained by:** Feyo-Protocol maintainers.  
**Sources of truth:** merged code, GitHub issues/PRs, CI evidence, and verified deployments. Read [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md) for the date-scoped status.

**In this contributor branch (2026-12-22; not merged or deployed):** Issue #159 adds read-only MCP tools to explain Testnet transaction XDR and page through account activity. Responses omit signatures, bound and mark ledger text as untrusted, redact secret-key-shaped text, and retain unknown activity operations as unexplained rows. See the [handoff](PROJECT_HANDOFF.md) for validation and PR status.

**In PR #212 (2026-12-22; not yet merged or deployed):** Issue #205 adds an offline practice route with a pretend wallet/ledger and four short lessons; #202 adds independent multi-account webhook polling with a durable failed-message queue and manual replay; #195 and #194 add read-only Testnet verifiers for Go and PHP. Each verifier and simulation preserves the distinction between an uncertain submission and independently verified settlement. See the handoff for actual validation and blockers.

**In PR #88 (2026-12-18):** exact issued-asset request links, informational SEP-1 issuer-domain checks, incoming Testnet payment reconciliation and an unpublished read-only verifier package. Review and CI are required before merge; deployment and real-wallet evidence remain separate.

**Merged RPC reads and payment follow-up (2026-12-19).** PR #139 merged bounded timeout fallback, recorded supported account/trustline parity and per-read provider/ledger observations. Native-only RPC portfolios explicitly exclude unknown trustlines. This contributor branch adds the shared-account and SAC review/sign/save/submit/recovery flow; review, CI, deployment and actual application wallet evidence remain separate. See the [handoff](PROJECT_HANDOFF.md).

**Proposed 2026-12-18 (#83–#86).** The payment safety branch adds optional Testnet RPC comparison, single-key checks, browser protection headers and local recipient warnings. Release depends on review and real Freighter validation. See [the handoff](PROJECT_HANDOFF.md).

## Proposed in #79–82

Review the second wallet against a real Testnet extension, the separate read-only MCP package, receipt rechecks and the manual funded Testnet workflow. Automated payments with temporary signers provide protocol coverage. Real-wallet and deployment evidence remain separate release gates.

**Contributor follow-up (#90, #91, #106; 2026-12-19):** inspection, separately reviewed Testnet claims and initial ledger-anchored reports merged in #108. PR #141 adds recorded per-asset reconciliation, affected-trustor pool revocation accounting and explicit unknown evidence; review/CI and deployment remain separate. The maintainer [approved the scoped #104 Testnet draft](https://github.com/Feyo-Protocol/feyo/issues/104#issuecomment-7864299140); exact dependencies, contract identities and connected-wallet fee-payer integration still require review, and live deployment requires a separate concrete pre-broadcast check. See the handoff for evidence and remaining limits.

**In PR #107 (2026-12-19):** strict-receive Testnet path quotes, separate review/sign/save/submit and independently verified path receipts; explicit test-anchor authentication and public SEP-24 information; policy-disabled-by-default MCP proposals; offline request/receipt QR codes and deliberate camera scanning. Maintainer corrections add fresh readiness checks, conservative recovery, bounded operations, import-boundary tests and independently decoded QR fixtures. Code and fixture validation do not establish live integration. The maintainer deferred real anchor sign-in and phone-scan evidence; follow-up steps are in [PR107_MANUAL_FOLLOWUP.md](PR107_MANUAL_FOLLOWUP.md). Merge, deployment and live evidence remain distinct.

**Passkey setup under review (#104 / PR #142; 2026-12-19):** the branch implements browser WebAuthn registration, prospective Testnet address derivation, explicit connected-wallet deployment review/sign/submission, independent creation/instance checks and fresh XLM SAC reads after reload. Virtual-authenticator and fixture checks are separate from genuine creation and receiving evidence, which remain outstanding. No smart-wallet spending, recovery, Mainnet or relayer is included.

## North star

Feyo is an **independent, open-source, non-custodial Stellar payment product**. It aims to make payments understandable, explicitly authorized, reliably executed, and independently verified for people, merchants, developers and eventually permission-limited AI agents.

Feyo is built as a useful startup-grade product, **not a reward program demonstration**. If eligible, we may participate in recurring Stellar Waves; we also maintain releases, security, support and genuine open-source contributions between Waves and without program participation.

## How this roadmap works

- **Merged:** code is on `main`, with evidence. **Deployed** is a separate status.
- **In PR:** proposed or tested but not part of `main` yet.
- **Planned:** a scoped need, not an implemented capability.
- **Exploration:** requires research, user or ecosystem input, a partner agreement, security review or regulatory check before issues are ready.
- Dates are **not promised**. Priorities respond to user needs, ecosystem changes, vulnerabilities, maintainability and contributors' capacity.
- GitHub issues are concrete work items. This document is the strategic direction; it must never be used to claim that a planned feature works.

## Foundation — verified merged baseline (November 1, 2026)

- Responsive Next.js/TypeScript application and MDX documentation/search, landing page and accessibility work.
- Testnet-only Varial/Freighter wallet public-account connection with network/account-change handling.
- Read-only XLM and issued-asset Horizon balances, retaining asset issuer identity.
- Exact-decimal, validated **session-local drafts** and honest status components.
- Open-source contribution guidelines, protected `main`, automated CI, docs checks and browser navigation tests.

**Not yet on this baseline:** unsigned transaction construction, signing, broadcasting, Feyo-created payments, durable transaction history, public payment API, agent tools, Mainnet or bank payouts.

### Delivered read-only verification milestone: PRs #30 and #31

[PR #30](https://github.com/Feyo-Protocol/feyo/pull/30) merged Node runtime and Playwright CI alignment ([#22](https://github.com/Feyo-Protocol/feyo/issues/22), [#23](https://github.com/Feyo-Protocol/feyo/issues/23)) plus the read-only Testnet Horizon verifier and trusted status integration. [PR #31](https://github.com/Feyo-Protocol/feyo/pull/31) added the user-facing exact-hash verification workflow, completed [#28](https://github.com/Feyo-Protocol/feyo/issues/28), passed merged-main CI, and was deployed to production. A November 22 production check using unrelated public Testnet evidence confirmed the exact match, amount-mismatch, and invalid-hash paths. Feyo did not create, fund, sign, or broadcast that transaction, and this milestone adds no payment execution.

## Phase 1 — trustworthy read-only Testnet workspace

**User outcome:** safely inspect wallet/balances, create and manage drafts, check recipient readiness and independently look up a known Testnet transaction without sending money.

- **Delivered — [#24](https://github.com/Feyo-Protocol/feyo/issues/24) (PR #40, outside contributor):** multiple **session-only** drafts with clear deletion and no fabricated persistence.
- **Delivered — [#25](https://github.com/Feyo-Protocol/feyo/issues/25):** recipient existence and exact issued-asset trustline readiness. PR #33 merged a read-only Testnet account preflight with issuer matching, visible authorization flags and reported limits; merged-main CI passed and the issue is closed. Memo/muxed-account requirements remain a later transaction-preparation concern.
- **Delivered — [#28](https://github.com/Feyo-Protocol/feyo/issues/28):** exact-hash read-only verification UI, bounded timeout/cancellation, pending vs failure cases, accessible browser coverage, and genuine public Testnet observation. The issue is closed after PR #31; this does not create a submitted-payment source.
- Mobile, accessible account/error states and clear explanation of Testnet limitations.

**Exit criteria:** real wallet/browser smoke test, real read-only Horizon observation (using public Testnet data only), deterministic negative tests, no leaked secrets, accessible UX and updated documentation.

## Phase 2 — deliberate, non-custodial Testnet payment execution

**User outcome:** review a payment, explicitly authorize it through the user's wallet, submit a safely tracked attempt and independently verify its result. No silent payments.

1. Recipient readiness and asset identity ([#25](https://github.com/Feyo-Protocol/feyo/issues/25)) — delivered as a read-only preflight in PR #33.
2. Bounded unsigned classic XLM transaction preview: account sequence, fee, timeout, full human-readable review and XDR decoding ([#26](https://github.com/Feyo-Protocol/feyo/issues/26)) — **delivered in PR #35** and production-checked on 2026-11-30.
3. Wallet signature only after explicit user approval, network/account revalidation; signing **does not broadcast** ([#27](https://github.com/Feyo-Protocol/feyo/issues/27)). Implemented in [PR #45](https://github.com/Feyo-Protocol/feyo/pull/45), merged on 2026-12-02. A real extension signature was observed during the 2026-12-04 Testnet smoke test.
4. [#49](https://github.com/Feyo-Protocol/feyo/issues/49): controlled Testnet submission with a locally persisted attempt identity, idempotency key, signed envelope and transaction hash before broadcast, recovery from ambiguous timeouts and identical-envelope retry. **Merged in PR #50, deployed, and exercised with one genuine 0.1 XLM Testnet transfer on 2026-12-04.** No new sequence while an earlier payment may land.
5. Integrate the delivered exact-match verifier ([#28](https://github.com/Feyo-Protocol/feyo/issues/28)) with the submitted-payment flow without weakening independently retrieved Horizon evidence. Merged in PR #50; the 2026-12-04 transfer matched an independently fetched successful transaction and exact native-XLM operation. The user reported `Verified · Testnet` in Feyo.
6. Privacy-aware receipts only after verifiable settlement evidence ([#29](https://github.com/Feyo-Protocol/feyo/issues/29)) — delivered in [PR #56](https://github.com/Feyo-Protocol/feyo/pull/56) for both read-only verification and the native-XLM submission flow. Merged-main CI passed, and a read-only receipt was observed in production on 2026-12-05 using already public Testnet evidence.

**Exit criteria:** at least one genuine funded Testnet transfer with publicly verifiable hash; wrong-network, wrong-asset, reject-signature, stale-balance, timeout, duplication and mismatch tests; review of the security/threat model. **This is not Mainnet readiness.**

## Phase 3 — useful stablecoin payments for merchants and apps

**User outcome:** issued-asset payment flows that work for real Stellar use cases rather than only a test dashboard.

- **Implementation merged in PR #59; live validation outstanding — [#58](https://github.com/Feyo-Protocol/feyo/issues/58):** exact issued-asset Testnet preview, trustline checks, wallet approval, saved-attempt submission and verification. Fixture coverage is required first; a real-wallet public-ledger smoke test and independent security review are separate gates. A test-issued token does not establish support for official USDC.

- Well-defined supported issued assets, issuer/trustline identity and limits. Research verified Stellar USDC paths; never hard-code any arbitrary issued asset as USDC.
- Payment requests/links, clear merchant and payer screens, careful memo handling, audit-friendly reconciliation and exports.
- **Merged and deployed — Issue #60 (PR #61):** reusable native-XLM Testnet request links with recipient/amount review and explicit import into the existing workspace. PR #61 integrates with the existing workspace while request links remain native-XLM only; it adds no authenticated invoices or request payment tracking.
- Privacy-conscious payment history with reliable error and retry states.
- Fee sponsorship/no-XLM onboarding only after security, cost and network behavior review.
- Developer examples and a versioned authenticated intent/status API, with durable idempotency, rate limits, access controls and observability.

**Exit criteria:** meaningful developer examples and independently verified funded **Testnet** stablecoin flows, issuer/trustline tests, operational security controls and a documented API contract.

## Phase 4 — developer SDK and permission-controlled agent integrations

**User outcome:** developers and approved agents can use reusable primitives without compromising user authorization.

- Stable SDK/client examples, versioned API contracts, webhook integrity and replay protection.
- Agent/MCP tools initially limited to search, read, validate and draft. Any payment execution requires explicit policy and human authorization, revocation, limits and independent evidence.
- Evaluate supported Stellar smart wallets, passkeys and agent tooling where technically justified; do not integrate solely for novelty.
- Developer onboarding, sample apps, reliability and security reviews.

**Exit criteria:** audited permission boundaries, access-control and replay tests, usable examples, public API documentation and real external developer feedback.

## Phase 5 — sustainable ecosystem and regulated expansion (exploration)

Potential future studies: provider-backed off-ramps relevant to Nigeria and other markets, MoneyGram-compatible experiences only if supported and authorized by providers, additional accessible/localized experiences, ecosystem interoperability and sustainable support infrastructure.

**Not commitments:** no bank payout, provider partnership, custody, Mainnet, regulated service or production launch may be announced without actual integrations, appropriate legal review and independent evidence.

## Prioritization and issue generation

Create an issue only if it solves a demonstrated developer/user problem or necessary safety/maintenance debt. Check existing code and duplicates, identify dependencies, keep PR scope reviewable, define specific acceptance tests and threat considerations. Quality and maintainability matter more than issue counts or points. Create work between Waves as needed; participate in any Wave only if program acceptance and rules permit.

Priority order: **payment correctness/security → real user utility → reliability → maintainability → accessibility/docs → polish**. Maintain separate security fixes and high-risk payments workstreams. Don't split a real engineering feature into artificial issues.

## Product and community signals

Measure authentic progress: verified Testnet payment walkthroughs, independent verification coverage, regression rates, CI reliability, reviewer responsiveness, external contributors' accepted meaningful work, published SDK/examples and developer adoption feedback. Attach evidence; avoid made-up metrics or inflated attribution.

## Roadmap review procedure

At every significant merge or release, and at least once before each prospective Wave: review main/PRs/issues, confirm actual deployed behavior, update issue dependencies and decision log, move features between statuses **only with evidence**, and record changes in [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md). Keep the public MDX roadmap accurate; internal program logistics belong in the [maintainer playbook](MAINTAINER_PLAYBOOK.md).


## PR #109 review — 2026-12-19

Implemented on the contributor branch, pending final CI and merge: unpublished framework-free checkout possible-match helpers (#101), exact-row Testnet batch review/sign/save/separate submission and recovery (#102), full muxed-destination handling through receipts (#103), and seeded parser properties with reproducible shrinking (#105). Existing classic payment/claim locks and encrypted backups also recognize batch attempts. Validation uses generated in-memory signers, mocked wallet messages and deterministic ledger fixtures. No new real-wallet transfer, npm publication or Mainnet readiness is claimed. Record final review, merge and deployment evidence in PROJECT_HANDOFF.md.


## PR #181 — WordPress block integration review (2026-12-21)

The original contributor implementation adds a shared shortcode/block PHP renderer, strict server-side validation and clean-WordPress tests. Maintainer corrections fix the test mount and API-v3 editor wrapper, exercise the actual editor using existing pinned Playwright, and capture screenshots in GitHub Actions. Merge remains gated on fresh required CI and the dedicated WordPress workflow. It adds no payment confirmation, wallet access, Mainnet or plugin-store publication.


## PR #182 — demo-shop implementation acceptance (2026-12-21)

The original contributor PR supplies the runnable local Testnet shop, server-owned exact prices, checkout/order pages and real-HTTP fixture coverage. PR #182 merged after fresh required CI passed. The maintainer explicitly deferred the genuine Testnet-order/public-hash smoke check; no live-wallet, funded-order, hosting or Mainnet claim follows from this acceptance.
