# Feyo — project continuity and engineering handoff

**Snapshot:** 2026-12-07. **Repository:** https://github.com/Feyo-Protocol/feyo. **Website:** https://feyo-silk.vercel.app/. **Public app:** https://feyo-silk.vercel.app/app. **Public docs:** https://feyo-silk.vercel.app/docs. **Rules:** `/AGENTS.md`, `/SECURITY.md` and `/CONTRIBUTING.md`.

> **IMPORTANT: State is date-scoped.** [PR #56](https://github.com/Feyo-Protocol/feyo/pull/56) merged on 2026-12-05 with passing merged-main CI and Vercel production deployment; a receipt for the previously verified native-XLM Testnet transfer was observed in production. [PR #57](https://github.com/Feyo-Protocol/feyo/pull/57) merged the documentation handoff at `c7aac28`; merged-main CI and Vercel deployment passed. Issue #58's issued-asset implementation is a separate branch/PR and has no real-wallet transfer evidence yet. The first Drips appeal was submitted on 2026-11-30 and remains pending in the last verified log; see `docs/WAVE_LOG.md`. Confirm GitHub and the worktree before treating this snapshot as current.

## 2026-12-07 — Agreed next priorities

1. Finish Issue #58 in draft PR #59: review payment and signed-attempt boundaries, cover meaningful gaps, obtain a separate security review and complete one user-controlled issued-asset Testnet smoke test before claiming live support. Merge and production deployment require maintainer approval.
2. Build a small merchant payment-request journey that gives a payer an exact recipient, asset and amount to review, then shows independently verified payment evidence. Scope it from real user feedback after the current payment path is sound; public APIs and agent execution remain later work.
3. Maintain an authentic contributor backlog from observed defects and product needs. Review outside contributions promptly, keep issue ownership clear and preserve attribution. Do not create issues merely to increase counts or apply Drips Program labels before approval.
4. Keep the README and demo evidence easy to verify: deployed behavior, CI, real Testnet transactions, contributor work and explicit limitations. The first appeal was pending in the last recorded observation; the Drips dashboard remains the source of truth. This priority order does not imply Wave eligibility or rewards.

## 2026-12-07 — Issue #58 first-pass maintainer review

- **State:** This follow-up is on `feat/testnet-issued-asset-payment` in draft [PR #59](https://github.com/Feyo-Protocol/feyo/pull/59), whose prior head was `ce752703cfaab7bee7e471ded76852b61f9758af`. No merge, production deployment, independent reviewer or live issued-asset transfer is claimed. The Vercel PR preview previously redirected unauthenticated access to sign-in.
- **Review and change:** Inspected exact trustline/issuer checks, unsigned XDR construction and decoding, signing comparisons, persisted asset-bound attempts, pre-broadcast rechecks and receipt matching. No blocking defect was established in this first pass; this is a maintainer self-review, not independent security approval. Added a deterministic five-character `credit_alphanum12` preview/XDR test because earlier issued-asset fixtures exercised only a four-character code. The manual smoke guide now records the Lab blank-operation validation pitfall observed during setup and a local-branch fallback when the preview is access protected.
- **Validation:** `npm test` passed 163 tests with one opt-in live test skipped; `npx tsc --noEmit`, ESLint, docs link check, docs search check and `git diff --check` passed locally. No new browser run or build was needed for the added test and documentation; the existing PR head had passed pinned Chromium CI before this follow-up. CI for the new head is pending until pushed.
- **Next gates:** Obtain a separate security review and user-controlled small Testnet issued-asset payment with independently matched transaction and operation evidence. The user's funded Testnet setup does not establish a trustline or payment; no new public wallet details are recorded here without consent. Keep PR #59 draft and claims limited to fixture-tested behavior until the gates are satisfied.

## 2026-12-05 — Issue #58 issued-asset Testnet execution (in progress)

- **Branch/base/state:** `feat/testnet-issued-asset-payment` from protected `main` at `c7aac285173858018ebef4f4146c141405fd1296`. Commit `661c8bc373d2136dd4e73dc6f3fadd9ff3dae26f` was pushed in [draft PR #59](https://github.com/Feyo-Protocol/feyo/pull/59) for Issue [#58](https://github.com/Feyo-Protocol/feyo/issues/58). The issue scopes exact code/issuer, ordinary non-issuer accounts, trustline safety, existing-attempt compatibility, and a small internal integration example. [PR CI](https://github.com/Feyo-Protocol/feyo/actions/runs/47494184810) and docs-search validation passed; Vercel reported its PR preview ready, though the public URL redirected unauthenticated access to Vercel SSO. No independent review, merge, production deployment or live issued-asset payment has occurred.
- **Implementation:** `src/lib/stellar/issued-asset-readiness.ts` checks exact authorized trustlines, source available balance after liabilities, destination capacity and XLM fee balance at preview and before submission. `payment-preview.ts` builds/decodes an issued-asset classic payment with exact issuer; wallet signing rechecks asset identity; `payment-attempt.ts` stores v2 asset-bound fingerprints while reading legacy v1 native-XLM attempts, rechecks accounts before broadcast, and expects exact asset/issuer from the independent verifier. `UnsignedPaymentPreview.tsx` displays the issuer and matches receipts to the saved asset. A guided `/docs/issued-assets` page provides an in-repository integration example, not a public SDK/API.
- **Validation so far:** local TypeScript typecheck, ESLint, docs links/search and 18-page production build passed. The deterministic suite passed 162 tests with one opt-in live test skipped; it includes issued-asset preview, exact-issuer signing, saved-attempt/submission/verification fixtures, wrong-issuer/tampered-attempt/changed-trustline rejection and legacy v1 native-attempt compatibility. The full browser/accessibility suite passed 57/57 with local system Chrome; [PR CI run 47494184810](https://github.com/Feyo-Protocol/feyo/actions/runs/47494184810) passed the same 57 browser/accessibility tests with supported pinned Chromium, plus lint, docs, unit, type and build. `npm audit --omit=dev --audit-level=moderate` found 0 production dependency vulnerabilities. No real extension signing or live issued-asset Testnet transfer is claimed yet.
- **Security/limits:** no asset is hard-coded or certified as USDC. Source/destination issuer exceptions, memos, asset issuance/trustline creation, Mainnet and external API remain out of scope. Preflight is an observation, not a guarantee; source reserve and network state can still reject an envelope. Browser-local signed XDR remains a bearer authorization. The next required actions are complete local docs/browser/CI checks, code review, and a user-controlled small Testnet issued-asset smoke test following `docs/ISSUED_ASSET_SMOKE.md`. Do not call the path production-verified until independent transaction and operation evidence exist.

## 2026-12-05 — Issue #29 verified Testnet receipts merged and deployed

- **State:** [PR #56](https://github.com/Feyo-Protocol/feyo/pull/56) merged on 2026-12-05 at `a99b1fbe162f5716cad638e9c90de1c1b097c6bf` after explicit maintainer approval; Issue #29 closed. [Merged-main CI](https://github.com/Feyo-Protocol/feyo/actions/runs/47487866669) passed and Vercel reported production deployment successful for that merge. The implementation branch was based on `38300e2`, with commits `15b6674` and `5aef433`. The Drips appeal remains pending per the latest maintainer report.
- **Implementation:** `src/lib/payments/receipt.ts` builds an in-memory receipt only from same-process opaque verifier evidence, with exact amount, asset identity, transaction/operation/ledger, source/destination, verification time and Testnet Horizon source. `VerifiedPaymentReceipt.tsx` renders a local record and user-controlled copy of text with shortened displayed addresses and a full-hash privacy warning. The read-only verifier and submitted native-XLM flow render it only after verified evidence; the submitted view also checks the evidence against the current saved attempt and clears stale cross-tab outcomes. No receipt is persisted, uploaded or treated as proof of off-chain delivery.
- **Validation:** on Node 22.23.3, docs links/search checks, TypeScript, ESLint, 158 deterministic unit/component tests (one opt-in live test skipped), and the 17-page production build passed. The local system-Chrome browser suite passed 53/56 on its first run; three failures were existing ambiguous text locators after the new receipt duplicated "Verified", ledger and amount text. The receipt heading and those locators were corrected; targeted browser reruns passed. The opt-in read-only live Horizon check of the already public 0.1 XLM Testnet transaction passed and built a receipt from genuine evidence (1 passed). The supported GitHub runner then passed the complete merged-main CI suite. On the production `/app`, a fresh read-only verification of the public transaction returned `Verified` and rendered a receipt for 0.1 XLM in ledger 6,074,190 with operation `26088447399694337`; the copy button reported `Shareable Testnet receipt copied.` No new wallet action or real network transfer was made for this milestone.
- **Limits/next action:** copied text is editable and its full transaction hash can reveal public addresses. This work does not add Mainnet, issued-asset execution, bank payouts or autonomous payment actions. Independent security review of the broader payment path remains outstanding. Keep the Drips appeal status separate; next prioritize threat-model review and broader Testnet failure-path evidence.

## 2026-12-04 — Public README and documentation evidence sync

- **Branch/base/state:** `docs/readme-working-testnet-flow` from `main` at `40e674d`; implementation commit `e691a50` was merged in [PR #55](https://github.com/Feyo-Protocol/feyo/pull/55) at `38300e2`. Merged-main CI passed and Vercel production deployment completed on 2026-12-04. The maintainer reports the first Drips appeal remains pending; this work does not establish program acceptance.
- **Change:** the README now links the deployed workspace, the verified native-XLM Testnet transaction and its operation, PR #50, and merged-main CI near the top. It distinguishes implemented XLM execution from planned stablecoin/Mainnet features. The public roadmap and security policy no longer describe the demonstrated Testnet transfer as unverified or imply that no Testnet transfer exists. No runtime code, wallet permissions, or network scope changed.
- **Validation:** on Node 22.23.3, `npm run docs:check` validated 10 pages and 18 internal links, `npm run docs:search:check` passed, `npm run lint` passed, `npm test` passed 155 tests with one opt-in live test skipped, and `npm run build` generated 17/17 static pages. `git diff --check` passed. No new wallet action or Testnet transfer was made for this documentation change.
- **Limits/next action at merge:** the transaction and operation details match the public Horizon evidence recorded below; one real-wallet transfer does not prove general reliability or Mainnet safety. The focused docs PR was approved and merged; the next product milestone was the evidence-backed receipt in PR #56.

## 2026-12-04 — First funded native-XLM Testnet smoke test

- **User and network observations:** The user showed a connected Varial/Freighter account on Stellar Testnet and two funded public accounts. The first 0.1 XLM envelope was signed but never submitted; after its displayed 14:26:42 UTC expiry, the original hash remained 404 following a later closed ledger and the source account sequence and balance were unchanged. The user confirmed Feyo showed it expired. A new user-approved envelope was then submitted; the user supplied its hash and reported Feyo displayed `Verified · Testnet`. A screenshot of that final Feyo badge was requested but had not yet been received at this snapshot.
- **Independent ledger evidence:** Canonical Testnet Horizon returned [transaction `848ce36bcad62fe88cb9f25dd078a1789b43673b4f4c38e5828f034095f55908`](https://horizon-testnet.stellar.org/transactions/848ce36bcad62fe88cb9f25dd078a1789b43673b4f4c38e5828f034095f55908) as successful in ledger 6,074,190 at 2026-12-04T14:29:57Z. Its [operations](https://horizon-testnet.stellar.org/transactions/848ce36bcad62fe88cb9f25dd078a1789b43673b4f4c38e5828f034095f55908/operations) include exactly one successful native-XLM payment from the consented source to the consented destination for `0.1000000` XLM. The successful transaction's `max_fee` was 26,027 stroops and its actual `fee_charged` was 100 stroops. The earlier signed envelope showed a 22,582-stroop bid but expired without submission. The user explicitly approved publishing the successful transaction hash, which also makes the associated public accounts linkable. The opt-in `npm run test:live:testnet` passed once with the exact public hash, source, destination and amount (1 passed, 0 failed). This was a genuine external network read, separate from deterministic CI fixtures.
- **Limits and next action:** One native-XLM success does not test all wallet/browser failures, issued assets, memos, receipts, Mainnet or off-ramp. An independent security review remains outstanding. [Issue #52](https://github.com/Feyo-Protocol/feyo/issues/52) corrected the UI label to **maximum network fee bid**; PR #53 merged at `3bb76eb`. The change affected wording only, not XDR or payment behavior. If the user supplies a verified-status screenshot, record it as user-provided UI evidence. Obtain consent before publishing further linkable wallet metadata.

## 2026-12-04 — PR #50 merged and deployed (pre-live snapshot)

- **State:** [Issue #49](https://github.com/Feyo-Protocol/feyo/issues/49) closed automatically when PR #50 merged into `main` at `e90d74560183fd6cfdc524852950b28846de990c`. [Merged-main CI](https://github.com/Feyo-Protocol/feyo/actions/runs/47326173348) passed. GitHub reported the Vercel production deployment successful; a read-only browser check loaded `https://feyo-silk.vercel.app/app` and saw “Testnet workspace • Explicit submission” and the Testnet-only footer. No Freighter extension was connected and no funded transaction was submitted. The user explicitly authorized merging PR #50; there was no separate human security review.
- **Documentation follow-up:** this branch corrects README, public roadmap/architecture, ADR-004, AGENTS and this handoff to distinguish merged and deployed code from a demonstrated payment. Issue #29 receipts, issued-asset execution, Mainnet and off-ramp remain out of scope.
- **Next action:** using two dedicated funded Testnet accounts and an explicitly approved amount, follow `docs/TESTNET_SUBMISSION_SMOKE.md` in a real browser with Freighter. Record extension/browser versions, public source/destination (with permission), exact amount, hash, ledger and operation; compare independent Horizon evidence before claiming the payment flow works. Do not provide recovery phrases, private keys or signed XDR. Independently review the submission threat model before treating Phase 2 as complete.

## 2026-12-04 — Issue #49 controlled Testnet submission review branch (pre-merge snapshot)

- **Branch/base/state:** `feat/issue-49-testnet-submission` from protected `main` at `ff0dc1e`. [Issue #49](https://github.com/Feyo-Protocol/feyo/issues/49) was opened with bounded native-XLM Testnet scope. Implementation commits `8dc9857` and `b92d84b` were pushed in [draft PR #50](https://github.com/Feyo-Protocol/feyo/pull/50) for security review. The `6affba6` PR checks, docs-search and Vercel preview passed; no merge or production deployment is claimed.
- **Implementation:** `src/lib/stellar/payment-attempt.ts` validates an exact signed native-XLM Testnet envelope, saves intent ID/idempotency key, fingerprint, fee, sequence, time bounds, signed XDR and transaction hash in browser local storage before any POST, and coordinates persistence/submission across Feyo tabs with Web Locks. It checks the exact hash against the independent verifier before submission, refuses a POST when Horizon lookup is unavailable, rechecks the source sequence, SEP-29 destination memo requirement and active wallet account/passphrase, and permits only a separate user click to POST the identical saved envelope to canonical Testnet Horizon. The preview builder also refuses memo-required destinations because this milestone has no memo support. A bounded submission timeout or HTTP failure remains uncertain; a 404 remains uncertain unless a ledger closed past expiry and a second hash lookup is still 404. It never creates a new sequence or claims settlement from an HTTP response. `UnsignedPaymentPreview` exposes separate submit, exact-hash recheck, same-envelope retry and resolved-attempt clearing controls, and recovers a stored attempt after reload/account reconnection even when session drafts are gone. The source-level preview now carries the intent idempotency key. Public README, architecture and roadmap copy distinguish the review branch from deployed behavior.
- **Validation actually run:** Node 22.23.3 `npm ci`; ESLint; docs link/search checks; `npm test` passed 155 with one opt-in live test skipped; Next type generation, TypeScript and 17-page production build passed. The full 55-test Playwright browser/accessibility suite passed using local system Chrome after the source-sequence and SEP-29 checks, including signing, separate submit, exact payment verification and reload recovery. The [supported-runner pinned Chromium check](https://github.com/Feyo-Protocol/feyo/actions/runs/47319740004) passed on `6affba6`; docs-search and Vercel preview also passed. All payment tests use deterministic wallet/Horizon fixtures. No actual extension approval, live Horizon submission or funded transfer was performed.
- **Limits and risks:** This branch needs maintainer security review and real-wallet Testnet evidence before the payment milestone can be claimed. Plain browser local storage holds signed XDR until a verified, definitively failed or independently expired attempt is cleared; it must remain Testnet-only and is inappropriate for a shared browser. Web Locks must be available for submission; an unsupported browser fails closed. Horizon 404 alone cannot release an attempt; the expiry path also requires a later closed ledger and a second 404. Browser storage is not an account-level server-side idempotency service. Only one account-local attempt is supported at a time. Issue #29 receipts and Mainnet remain separate.
- **Next action:** review draft PR #50 and check CI, then perform the real Freighter Testnet signing smoke check and a small funded Testnet transfer with explicit approval of source, destination and amount. Observe the exact public ledger hash and matching operation before calling the Phase 2 payment flow demonstrated. Keep the Drips appeal evidence factual; approval is not guaranteed.

## 2026-12-03 — Next.js security upgrade in separate worktree

- **Branch/base/state:** `fix/next-security-upgrade` was created in `/home/ali/Desktop/feyo-next-security-upgrade` from protected `main` at `b8df2fbff939c5e22cd24bb1e8d985c0ab69d6be`, then reconciled with PR #46 merge `1b35e58336b4a3538b0b398faa8d2af390cbacaf`. Implementation commit `2c48741` and combined head `0460e6e` merged through [PR #47](https://github.com/Feyo-Protocol/feyo/pull/47) at `160a4e638420fef6ddb8975f2f699a437bf55f9e`. Both PRs and merged-main CI passed supported-runner checks. Production deployment and observation have not been verified. The original `/home/ali/Desktop/feyo` checkout remains on its historical Issue #36 branch.
- **Implementation:** The prescribed `next upgrade --agent=security` flow selected Next.js 16.5.0. `package.json` and `package-lock.json` align `next`, `@next/mdx` and `eslint-config-next` at 16.5.0. `next.config.ts` sets `experimental.agentUpgrade: "security"` while preserving the existing MDX, Cache Components, Partial Prefetching and Turbopack configuration. No payment, wallet, network or public API behavior was intentionally changed.
- **Validation actually run:** Node 22.23.3 `npm ci`, lint, docs links/search checks, `npm test`, Next type generation, `tsc --noEmit` and the 17-page production build passed locally. The original security branch passed 52 browser/accessibility tests; after merging PR #46 into it and resolving the handoff, the combined branch passed all 54 browser/accessibility tests with local system Chrome and one worker. Playwright 1.56.1's pinned Chromium cannot be installed on this Ubuntu 26.04 host. `npm exec -- next --version` confirmed 16.5.0. `npm audit --omit=dev` still reports zero production dependency advisories on the combined branch, down from the prior moderate Next.js advisory set. The full audit still reports eight development dependency advisories (seven moderate, one critical transitive `cross-spawn`); they require separate triage. The combined [PR #47 CI run 47134799269](https://github.com/Feyo-Protocol/feyo/actions/runs/47134799269) and [merged-main CI run 47135505661](https://github.com/Feyo-Protocol/feyo/actions/runs/47135505661) passed Node 22.23.3 installation, lint, docs, unit/component tests, type generation, build and all 54 browser/accessibility tests with pinned Chromium on Ubuntu 24.04; [Docs Search Validation run 47134799301](https://github.com/Feyo-Protocol/feyo/actions/runs/47134799301) also passed. No real wallet, live Horizon or funded transaction was used.
- **Limits/next action:** Separately verify the production deployment and copy interaction before claiming them live. Investigate the remaining development dependency advisories in a focused follow-up. Continue the real Freighter Testnet signing smoke check without broadcasting.

## 2026-12-03 — Issue #36 unsigned XDR copy control

- **Branch/base/state:** `feat/issue-36-copy-preview-xdr` from protected `main` at `b8df2fbff939c5e22cd24bb1e8d985c0ab69d6be`. Implementation commit `d9b6a18` and handoff commit `cfb9b6f` were merged in [PR #46](https://github.com/Feyo-Protocol/feyo/pull/46) at `1b35e58336b4a3538b0b398faa8d2af390cbacaf`; production observation remains pending. [Issue #36](https://github.com/Feyo-Protocol/feyo/issues/36) was open with no discussion or assignee when selected. PR #45 was confirmed merged on GitHub, correcting the previous handoff's now-stale unmerged description.
- **Implementation:** `src/components/payment/UnsignedPaymentPreview.tsx` adds a keyboard-accessible Copy XDR button inside the unsigned XDR details. It copies exactly `preview.unsignedXdr`, announces success or clear unavailable/denied feedback through a polite status region, and invalidates late clipboard results when the preview changes or unmounts. `src/app/app/workspace.css` adds narrow spacing. There are no new dependencies, public APIs, wallet permissions, network calls, transaction submission or settlement claims.
- **Validation actually run:** Node 22.23.3 `npm ci`, lint, docs links/search checks, `npm test` (146 passed, one opt-in live test skipped), Next type generation and `tsc --noEmit` passed locally. The local production build passed on retry after Next.js 16.4.2 first stopped with a security upgrade recommendation; the retry repeated that warning. Eight focused browser tests and the full 54-test browser/accessibility suite passed using local system Chrome with one worker, including exact clipboard contents, denied/unavailable paths and unchanged unsigned status. This local browser evidence is provisional because Playwright 1.56.1's pinned Chromium installer rejects Ubuntu 26.04. [PR #46 CI run 47127487758](https://github.com/Feyo-Protocol/feyo/actions/runs/47127487758) passed on Ubuntu 24.04 at commit `cfb9b6f`, including `npm ci`, lint, docs checks, 146 unit/component passes (one opt-in live test skipped), type generation, TypeScript, build, pinned Chromium installation and 54 browser/accessibility tests. No real wallet, live Horizon or funded transaction was used.
- **Limits/next action:** The copy action exposes only the already displayed unsigned XDR. PR #46 is merged and Issue #36 is closed. The Next.js security upgrade is separately proposed in PR #47. Continue the real Freighter Testnet signing smoke check for merged Issue #27 without broadcasting.

## 2026-12-02 — Issue #27 in PR #45

- **Branch/base/state:** `feat/issue-27-wallet-signing` from `32ee8318a0406048726621e0b93b5edbafd9ce2e`. Implementation commit `3f021a1285f870d64094db5ea8243cdb66ea3172` and handoff commit `d1230f795890db1d75d309da0feb34007a13a446` were pushed; [PR #45](https://github.com/Feyo-Protocol/feyo/pull/45) is open. Vercel reported preview deployment complete, which is not a production or real-wallet check. As of 2026-12-02 16:20 UTC, GitHub Actions showed no run for this PR; CI remains unverified. Review, merge and production deployment are pending. [Issue #27](https://github.com/Feyo-Protocol/feyo/issues/27) has a maintainer approach comment and is assigned to @Alike001. No other open PR was found when work began.
- **Implementation:** `src/wallet/payment-signing.ts` and the typed Freighter adapter require an in-session reviewed native-XLM preview plus separate `approved: true` click path. The adapter re-decodes the unsigned XDR, checks exact Testnet wallet address/passphrase and fresh source sequence before signing, passes the passphrase/address explicitly to Freighter, then rechecks context, expiry and source sequence and validates the returned envelope hash and source signature. `src/lib/stellar/source-sequence.ts` performs bounded canonical Testnet Horizon reads. `UnsignedPaymentPreview` offers the explicit signing button and shows `Signed · Not submitted` only after validation, discarding signed XDR. `WalletConnection` and `Workspace` share the same adapter. The public API adds `FreighterAdapter.signReviewedPayment()` and the optional `FreighterProviderApi.signTransaction` test seam. `confirmUnsignedPaymentReview()` now fingerprints the reviewed preview as well as requiring same-process provenance.
- **Validation actually run:** Node 22.23.3 `npm ci`, lint, docs links/search, `npm test` (146 pass, 1 opt-in live skipped), Next type generation, `tsc --noEmit` and 17-page production build passed. The seven new signing/source-sequence tests passed after the final test assertion was added. New tests are deterministic provider/Horizon fixtures. The six focused browser tests and all 52 browser/accessibility tests passed with local system Chrome and one worker, including explicit click, signed envelope and denial; this is provisional browser evidence. The first two-worker full run had three timeouts in unrelated tests under local load; those cases passed individually on a fresh build with one worker. Pinned Playwright Chromium was unavailable locally (`chromium_headless_shell-1194` missing). No real Freighter approval, live Horizon lookup or funded transaction has been performed.
- **Limits and risk:** This is authorization only. No signed envelope is persisted by the workspace, no submission or receipt is created, and no Mainnet or issued-asset signing is exposed. The signing check requires an Ed25519 source signature, so multisig/hardware signer arrangements need separate review. `npm ci` reported nine dependency advisories; production-only audit reported one moderate Next.js set with no fix available. Review dependencies separately.
- **Next action:** confirm PR #45 supported-runner pinned Playwright CI and obtain maintainer security review before merge. After merge, manually check the real Freighter Testnet approval/rejection UX without broadcasting, then consider a separately designed submission issue under ADR-004.

## Permanent project document map

This document is a **date-scoped handoff**, not the entire roadmap. Future agents should consult:

- `AGENTS.md` — required engineering, security and safe-merge rules.
- `docs/PRODUCT_ROADMAP.md` — multi-phase product strategy, dependencies and exit evidence.
- `docs/MAINTAINER_PLAYBOOK.md` — maintainer duties and conditional recurring Drips Wave workflow.
- `docs/ARCHITECTURE_DECISIONS.md` — decisions and why they were made; append new ADRs for major changes.
- `docs/WAVE_LOG.md` — factual application, eligibility, cycle and appeal notes.
- `src/app/docs/roadmap/page.mdx` — truthful public product roadmap.

At each milestone, update this handoff with actual evidence and the precise next action. A local pass, green PR check, merge, preview, production deployment and production observation are distinct states.

## 1. Why Feyo exists

Feyo is a maintained, independent, non-custodial Stellar payment product for humans, applications and eventually permission-limited AI agents. Its first usable workspace is Testnet-only. It must clearly separate preparing a payment, wallet authorization, network submission and independently verified settlement. It is not a hackathon demo, Drips-specific project or marketing mockup.

**Do not change the product name, replatform the app, add gratuitous features or assert completed payment capabilities without scope agreement.** Build a technically correct, accessible product while maintaining the established design language.

## 2. Implementation status

| Feature | Verified status | Still not implemented |
| --- | --- | --- |
| Marketing site, responsive workspace, MDX docs/search | Deployed | — |
| Varial/Freighter public wallet connection and Testnet gating | Public-address access and signing deployed; real-wallet signing observed on 2026-12-04 | No Mainnet support |
| Horizon XLM/issued-asset balance reads | Deployed | — |
| Recipient account and issued-asset readiness | Merged in PR #33, deployed and manually production-checked (native XLM) | Issued-asset trustline states not yet observed in production |
| Exact-decimal local draft validation and honest status component | Deployed | Persistent payment intents/history |
| Independently query Horizon transaction + operations and check exact payment match | Merged in PR #30 and deployed; linked to the submitted-payment flow in PR #50 | — |
| User-facing exact-hash lookup with bounded requests and accessible outcomes | Merged in PR #31, deployed and manually production-verified | Read-only lookup itself does not execute payments |
| Node runtime and reproducible Playwright version alignment | Merged in PR #30; merged-main CI passed | — |
| Session-only multiple draft history | Merged in PR #40 (outside contributor @Oluwa-Laughter) and deployed | No persistence by design |
| Recipient/trustline readiness | Merged in PR #33 and deployed | Issue #25 closed |
| Unsigned classic payment preview | Merged in PR #35, deployed and manually production-checked | Native XLM only; issued assets and memos remain unsupported |
| Explicit user-reviewed wallet signing | Merged in PR #45; real-wallet signature observed on 2026-12-04 | Signing alone does not submit or settle |
| Copy unsigned preview XDR | Merged in PR #46; pinned Chromium CI passed | Production observation remains |
| Next.js security upgrade | Merged in PR #47 at 16.5.0; combined PR and merged-main CI passed | Production observation remains |
| Bounded, idempotent Testnet submission | PR #50 merged and deployed; one native-XLM real-wallet transfer independently verified on 2026-12-04 | Broader failure-path evidence and independent security review outstanding |
| Receipts backed by verified network evidence | PR #56 merged and deployed; one production read-only receipt check passed | No off-chain delivery or Mainnet proof |
| Mainnet settlement, custody, off-ramp, public API/MCP execution | Not implemented | Future security/regulatory design |

The production `/app` includes a controlled native-XLM Testnet submission path after PR #50. One real-wallet funded transfer matched independent Testnet ledger evidence on 2026-12-04. Issue #29 receipts deployed in PR #56 and were observed in the production read-only verifier on 2026-12-05. Public balance, recipient readiness, drafts, unsigned preview and exact-hash verification were delivered earlier.

## 3. Delivered read-only verification milestone (verified 2026-11-22)

- [PR #30](https://github.com/Feyo-Protocol/feyo/pull/30) merged the read-only Testnet Horizon verifier, exact operation matching, trusted `PaymentStatus` evidence adapter, Node 22.23.3 alignment and reproducible Playwright CI. Its protected-main merge SHA is `be02fa449078a7cf66ed1cafbc0c105fb8272872`.
- [PR #31](https://github.com/Feyo-Protocol/feyo/pull/31), **“feat(stellar): add safe Testnet payment verification UI,”** merged the user-facing workflow. Its protected-main merge SHA is `4670b5511140b8397bd6858ef06362652c6e91b7`.
- [Issue #28](https://github.com/Feyo-Protocol/feyo/issues/28) is closed as completed. The implementation is no longer local, pending review or awaiting deployment.
- GitHub CI on merged `main` passed. The production workflow at https://feyo-silk.vercel.app/app was manually checked successfully on 2026-11-22.
- Runtime remains Node >=22.13; `.nvmrc` and CI use Node 22.23.3. Playwright remains pinned to 1.56.1 on the supported Ubuntu 24.04 CI runner.

### Deployed behavior and trust boundaries

- `/app` accepts a Testnet transaction hash plus expected source, destination, exact decimal amount, native/issued asset identity and issuer where required.
- Shared preflight validates the request and converts the amount to exact stroops before Horizon. Invalid input makes no Horizon request.
- Each lookup has a strict 10-second deadline and explicit cancellation. Input edits, component unmount, replacement lookups, wallet account changes, disconnects and network/passphrase changes invalidate stale responses.
- The UI distinguishes `verified`, `failed`, `mismatched`, `not_found`, `malformed`, `invalid_request` and `unavailable`. Only same-process opaque verifier evidence can render `Verified`.
- Verified, failed and mismatched outcomes display independently retrieved transaction evidence and a validated Stellar Expert Testnet link. Inputs are session-only and are not logged or persisted by the workflow.
- Verification requires the canonical Testnet Horizon URL and passphrase, successful transaction evidence, a positive ledger, and an exact matching payment operation for source, destination, asset type/code/issuer and integer amount. Incomplete or contradictory evidence fails closed; Horizon 404 means pending/absent, not confirmed failure.
- The injected client remains a trusted-code test seam, not an untrusted public parameter. Serialized verification-shaped data is not portable evidence and must be freshly verified.

### Production verification evidence — 2026-11-22

The manual production checks used unrelated public Stellar Testnet ledger evidence:

- **Transaction hash:** `ec29030e87bb7707b7a60de39bba8af2252e54c20ae4316a61ee5b4b176ad81c`
- **Source:** `GCVKD2NSWNYOK6BS3PUMELUW6IRQBYJVW66UFTZWOKLYNBPR4FTQMIHR`
- **Destination:** `GCVVDPD4M4YOAXEKXJ6YQLPFO43F5MEMSG3J7FOVRBWSMYT7KT7QDHOS`
- **Asset/amount:** native XLM, exactly `1.87`

Observed production results:

1. Exact expected details returned **VERIFIED** and displayed transaction evidence, ledger, operation, source, destination, `1.87 XLM` and a Stellar Expert Testnet link.
2. Changing the amount to `1.88` returned **PAYMENT MISMATCH** and identified the amount mismatch.
3. Entering an invalid/short transaction hash returned **INVALID REQUEST**, stated that the hash must contain exactly 64 hexadecimal characters, and made no Horizon request.

This transaction was public third-party Testnet evidence. Feyo did **not** create, fund, sign or broadcast it. These checks prove deployed read-only matching behavior, not payment execution, ownership of the transaction, off-chain delivery, fiat payout or Mainnet settlement.

### Validation provenance

- Before merge, the Issue #28 implementation passed lint, documentation link/search checks, 97/97 non-skipped unit/component tests (98 total; opt-in live test skipped by default), Next type generation, TypeScript and a 17/17-page production build. The 36-scenario browser/accessibility suite passed provisionally with the local system Chrome; the unsupported local Ubuntu 26.04 host could not install the pinned Playwright Chromium revision.
- The earlier opt-in live Horizon check passed against the same unrelated public Testnet transaction. It made no funded Feyo transfer.
- The supported GitHub Ubuntu 24.04 runner supplied the authoritative pinned-browser evidence; GitHub CI on merged `main` passed.
- Production browser behavior was then manually verified with the three cases recorded above.
- This documentation synchronization was validated on `docs/sync-pr31-production-state` with Node 22.23.3: lint passed; docs links passed for 10 pages and 18 internal links; the regenerated docs search index matched; `npm test` passed 97 tests with one opt-in live test skipped; Next route type generation passed; `tsc --noEmit` passed; and the production build generated 17/17 static pages. No new live Horizon call, wallet action or funded transaction was needed for this documentation-only task.
- `npm audit` previously reported nine moderate full-tree/development entries and one moderate production Next.js advisory with no compatible fix offered at that time. Review dependency upgrades separately; do not fold them into this documentation synchronization.

### Delivered Issue #25 recipient readiness — merged in PR #33 (2026-11-30)

- Branch: `feat/issue-25-recipient-readiness` (implementation commit `8aaeed58`); merged to protected `main` as `924863767f6c7798c68a9521cc3774d0b76653db`. Issue #25 is closed; merged-main CI passed; Vercel reported the production deployment completed.
- Adds `src/lib/stellar/recipient-readiness.ts` and `src/components/payment/RecipientReadiness.tsx`; inserts a non-blocking preflight into the existing `/app` draft form.
- Uses the canonical Testnet Horizon `/accounts/{address}` endpoint. Invalid public addresses and invalid asset identities are rejected before any request. Issued-asset trustlines match exact code **and** issuer.
- Reports funded/unfunded destinations, visible matching/missing trustlines, authorization flags, reported balance/limit, Horizon errors, malformed/unknown and cancellation outcomes. A same-code/different-issuer trustline is never a match.
- Includes a strict 10-second deadline for the full fetch and response-body read; timeout/cancellation aborts the request and stale destination changes or wallet/network context changes suppress old UI results.
- Readiness is observational only. It does not establish that a future payment will succeed, and it does not create/fund accounts or trustlines, construct/sign/broadcast transactions, or enable Mainnet.
- Test additions cover native and issued assets, exact issuer matching, authorization/limit states, malformed responses, Horizon failures, timeout despite ignored abort, caller cancellation, invalid-address no-request behavior and browser stale-destination handling.
- **Validation:** before merge, ESLint, documentation links, docs search, TypeScript, unit tests, production build and all 42 Playwright browser tests passed locally (system Chrome, because the pinned Playwright 1.56.1 Chromium installer does not support Ubuntu 26.04). PR #33 checks and merged-main CI then passed on the supported GitHub runner. No manual production observation of readiness states has been recorded yet.

## 3a. Production evidence — recipient readiness and unsigned preview (2026-11-30)

Manual checks by the maintainer at https://feyo-silk.vercel.app/app with Freighter on Testnet, using maintainer-controlled Friendbot-funded Testnet accounts (no monetary value):

- **Funded recipient** `GDK6RA2FRRBVKCUCMAVOKFT3DBMFIS6WLIO2LZJVEVLKNIBTQFGBT76O` → `Funded destination observed`, native balance 10000.0000000 XLM.
- **Never-funded address** `GDWORJ6COGRHG3TI3GNA6HF4QZNLGL32MW34K3FSLDELOBOEKR3A5BDR` → `Destination not present on Testnet` (Horizon 404).
- **Unsigned preview** from source `GBF2ISMXZSMMMABL4KEPVAW67JFWQ5PECXC26UUFJOU5A3RXTFATNLY6` to the funded recipient, 1.5 XLM → `Not signed · Not submitted`; decoded fields showed 15000000 stroops, sequence 25769924035084289, fee 26825 stroops (from live fee stats), 5-minute time bounds and 0 signatures. After acknowledging, `Confirm review` produced `Reviewed · Not signed · Not submitted`.
- **Independent ledger check** afterwards: Horizon reported the source account sequence still `25769924035084288` (one below the previewed sequence), native balance exactly 10000.0000000 XLM, and its only transaction was the Friendbot funding at 2026-11-30T07:29:45Z — before the preview. No transaction was signed or submitted.
- **Observation:** Testnet `fee_charged.p70` was volatile (26825 stroops at preview time, 54637 shortly after, mode 100). Fees stay below the 100,000-stroop ceiling, but a follow-up may revisit the fee policy.

## 4. Payment architecture and safety constraints

Target flow (not all implemented):

`validated intent → recipient/trustline readiness → fresh sequence/fee/time bound → unsigned XDR review → user-controlled wallet approval → signed envelope → persisted attempt/hash → controlled Testnet submission → exact-hash network lookup → matching payment operation → evidence-backed status/receipt`.

- Never request or hold secret seeds/recovery phrases. Enforce the explicit Testnet passphrase.
- Use precise decimal strings/stroops and preserve issuer, source, destination and memo/muxed-account semantics where appropriate.
- Signature != submission != verified settlement. A transaction hash alone is not enough when the operation does not exactly match the intended payment.
- Persist intent fingerprint, unique attempt, signed-envelope identity, sequence and hash **before** any future broadcast; query the original hash before retries and avoid sequence changes after ambiguous outcomes.
- Public addresses and hashes are linkable privacy data. Do not add sensitive logging or fabricate receipts. Never enable production/Mainnet money movement under a read-only issue.

## 5. Issue backlog and dependencies

1. [#22](https://github.com/Feyo-Protocol/feyo/issues/22): Node runtime. **Completed in PR #30.**
2. [#23](https://github.com/Feyo-Protocol/feyo/issues/23): Deterministic browser CI. **Completed in PR #30.**
3. [#28](https://github.com/Feyo-Protocol/feyo/issues/28): Read-only payment verification. **Completed across PRs #30 and #31; deployed and production-verified.**
4. [#24](https://github.com/Feyo-Protocol/feyo/issues/24): Session-only draft history; avoid confusing drafts with paid-transaction history. **Completed in PR #40 by an outside contributor; merged and deployed.** Logic in `src/lib/payments/drafts.ts`, UI in `src/components/payment/SessionDraftList.tsx`; tests in `tests/session-drafts.test.tsx` and `tests/browser/session-drafts.spec.mjs`.
5. [#25](https://github.com/Feyo-Protocol/feyo/issues/25): read-only recipient/trustline readiness. **Completed in PR #33; merged and deployed.**
6. [#26](https://github.com/Feyo-Protocol/feyo/issues/26): Bounded unsigned classic XLM Testnet payment preview with safe sequence/fee/timeout handling and human-visible XDR decoding. **Completed in PR #35; deployed and production-checked.**
7. [#27](https://github.com/Feyo-Protocol/feyo/issues/27): Explicit wallet signing authorization for a reviewed Testnet envelope, **without submission**; implemented on `feat/issue-27-wallet-signing` in PR #45, pending CI/review/merge/deployment.
8. **Separate issue needed before execution:** controlled Testnet submission with durable attempt storage, idempotency and ambiguous-outcome recovery. Do not quietly add broadcasting in #27 or #28.
9. [#29](https://github.com/Feyo-Protocol/feyo/issues/29): Privacy-aware receipts, only after trusted verification and tests; no offline proof of a real on-chain payment.

Do not duplicate #28 or treat the deployed verifier as proof that construction, signing, submission or receipts exist.

## 6. Collaboration and quality gates

- Protected `main` is maintained through small, reviewed PRs. Preserve contributors' fork branches and authorship. Issue assignment and contribution workflows are in `CONTRIBUTING.md`.
- CI requires Node installation, lint, docs links/search, unit tests, typecheck, Next build and pinned-browser navigation/accessibility checks. Run commands from `AGENTS.md`.
- Record test provenance precisely: **fixture**, **manual real wallet**, **live Horizon**, **funded Testnet transfer** or **deployed production**. Do not interchange them.
- No force pushes, destructive resets, fabricated review evidence or undocumented new dependencies. Scope breaking changes and security risk separately.

## 7. Drips Stellar Wave context — not a product requirement

- Feyo's Stellar Wave maintainer application was rejected. The notice was reportedly received around **2026-11-13**, but the exact Drips dashboard timestamp remains the source of truth.
- The first appeal was submitted through the official in-app form on 2026-11-30. Drips showed it as pending review; the decision remains unconfirmed. The exact submission and evidence are in `docs/WAVE_LOG.md`.
- Substantive merged work since rejection includes PRs #30, #31, #33, #35, #40, #41, #45, #50, #53, #54 and #55. The pending appeal was submitted before the live transfer and latest documentation merges; none of this guarantees acceptance, Wave eligibility, rewards or permission to apply Program labels.
- Do not invent usage, funded-payment evidence or ecosystem claims. Record any official Drips decision before updating eligibility language.
- Keep Drips/reward motivation out of public product marketing. Feyo's roadmap remains independent of the program.

## 8. Exact next actions for the next agent

1. Obtain independent review of the signed-XDR storage and submission threat model, and exercise broader Testnet rejection, timeout and ambiguous-outcome paths before any Mainnet discussion.
2. Keep Issue #37 available as a scoped contributor task and review genuine contributor PRs. Issued-asset execution remains a separate milestone with exact issuer and trustline safety.
3. Await the first Drips appeal decision and record its actual outcome in `docs/WAVE_LOG.md`. Do not claim approval or Wave eligibility before Drips decides.

### Template for updating this handoff after any PR

`YYYY-MM-DD — PR #N — branch/SHA — state (local/pushed/merged/deployed) — exact functionality — tests (fixture vs live) — security/known limitations — next issue/step.`

### Milestone history

- `2026-11-21 — PR #30 merged at be02fa4 — protected main — Node/Playwright alignment, read-only Testnet verifier and trusted status contract merged; no construction, signing, broadcast or Feyo-funded live transaction.`
- `2026-11-21 — PR #31 merged at 4670b55 — protected main — user-facing bounded Testnet verification UI merged, Issue #28 closed and merged-main GitHub CI passed; no payment execution.`
- `2026-11-22 — production /app — exact third-party public Testnet evidence verified; 1.88 mismatch and invalid short-hash preflight also behaved correctly; no Feyo-created/funded/signed/broadcast transaction — next: synchronize documentation and prepare appeal evidence.`
- `2026-11-22 — docs/sync-pr31-production-state based on 4670b55 — local documentation-only synchronization; roadmap, README, architecture status, Wave log, handoff and generated docs search index updated; required local checks passed on Node 22.23.3 — no feature, signing, broadcast, custody or Mainnet change — next: review/open the focused docs PR, then prepare Drips appeal evidence.`
- 2026-11-30 — Issue #25 implementation pushed on `feat/issue-25-recipient-readiness` at commit `8aaeed58`; local lint, docs, TypeScript, unit tests, production build and all 42 browser tests passed. GitHub CI and PR review remain pending; not merged or deployed.
- `2026-11-30 — PR #33 merged at 9248637 — protected main — read-only recipient account and exact issued-asset trustline preflight; Issue #25 closed; merged-main CI passed; Vercel production deployment completed — no construction, signing or broadcast — next: manual production readiness check, then #26.`
- `2026-11-30 — docs/sync-issue-25-merged-state — documentation-only sync of README, public roadmap/architecture MDX, product roadmap, handoff and Wave log to the merged PR #33 state.`
- `2026-11-30 — feat/issue-26-unsigned-payment-preview based on main — unsigned native-XLM Testnet payment preview (src/lib/stellar/payment-preview.ts, UnsignedPaymentPreview component) with Horizon source/destination/fee reads, 10s deadline, fee ceiling, 5-minute time bounds, XDR re-decode check and explicit non-forgeable review step — tests: 14 new fixture unit tests (130 pass, 1 live skipped) and 4 new browser tests (46/46 with system Chrome on Ubuntu 26.04) — no signing, submission, private keys or Mainnet — next: PR CI, review, merge, deploy, manual preview check.`
- `2026-11-30 — PR #35 merged at c5aaf2b — protected main — unsigned native-XLM preview; Issue #26 closed; merged-main CI passed; deployed; production readiness and preview checks recorded in §3a with independent Horizon confirmation that nothing was submitted — next: contributor triage and Drips appeal.`
- `2026-11-30 — feat/ux-honest-first-impression — landing hero now depicts the real /app unsigned-review screen with sample Testnet values (replacing an illustrative dashboard with invented volume/settlement figures); added a "Working today" section linking to live features; corrected the stale "integration is planned" copy; replaced the conceptual API sample with real src/lib/stellar calls; fixed the unstyled LOCAL ONLY tag and updated the /app intro — tests: 130 unit, 46/46 browser (system Chrome) — no behaviour or trust-boundary change.`
- `2026-11-30 — PR #40 merged at b5a4055 (outside contributor) — session-only multiple drafts, closes #24; PR #41 merged at 8c342fb — honest landing page and /app fixes; merged-main CI passed and Vercel deployed both — next: Drips appeal.`
- `2026-12-02 — PR #45 opened from feat/issue-27-wallet-signing at d1230f7, base 32ee831 — reviewed native-XLM Testnet wallet signing without broadcast; local Node 22.23.3 checks and 52 system-Chrome browser fixtures passed; pinned-browser GitHub CI had not appeared as of 16:20 UTC; Vercel preview completed; no real-wallet sign, live Testnet transaction, merge or production deployment — next: investigate/await CI and obtain security review.`
