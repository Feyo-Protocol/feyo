# Feyo — project continuity and engineering handoff

## 2026-12-19 — Mariam1906 shared-account and contract-payment follow-up (#97–98)

- Branch `Mariam1906:feat/shared-and-contract-payments`, based on upstream main `0b5b4fbd5babc04233c10b46621c99ce4a210cf5` (merged PR #107); no PR, merge, deployment or Mainnet action is claimed. Both issues assigned to Mariam1906; the earlier PR #110 merged the standalone building blocks.
- #97: [cosigning](../src/lib/stellar/cosigning.ts), [extended execution](../src/lib/stellar/extended-payment.ts), [wallet adapter](../src/wallet/testnet-wallet.ts) and [workspace panel](../src/components/payment/ExtendedPaymentPanel.tsx) add explicit independently decoded package review/export/import, private bearer warning, up to 24 hours of bounded validity, signer eligibility and canonical order, save only after the threshold, and separate controlled submission. Refresh current signer weights, threshold, sequence and account before broadcast. Independent Horizon verification matches the original hash and exact classic payment. Duplicate, unknown, wrong-transaction and removed signers are not counted.
- #98: [SAC helper](../src/lib/stellar/contract-transfer.ts) and the above panel accept Testnet C-address drafts and review the actual simulated envelope, derived asset SAC, base and capped resource fees, source-only authorization, amount, asset/issuer, addresses and expiry. Verify the original transaction envelope/result and exact transfer event using fixed Testnet RPC. Version 5 records for both flows participate in the existing per-source Web Lock, cross-kind interlock and validated backup, keeping old readers. Ambiguity retains the original hash; contract expiry can be cleared only if RPC retention covers the validity window and a later ledger proves expiration.
- Automated evidence: [unit integration tests](../tests/extended-payment.test.ts), [cosigning tests](../tests/cosigning.test.ts), [SAC tests](../tests/contract-transfer.test.ts), [mocked browser flows](../tests/browser/extended-payment.spec.mjs). No secret or signed XDR is in the repo. Test fixtures are synthetic, not live ledger evidence. Initial focused Chromium tests passed (2); Node 22.23.3 npm ci, 319 unit tests/one opt-in live skip, verifier (7), checkout (9), MCP (5), lint, docs link/search and build passed. Initial full browser run: 130 passed, one selector collision fixed by renaming the new warning class. Rebuilt and focused rerun passed all 3 tests, including wrong-contract and modified-simulation refusals. Final full browser run is in progress.
- #98 live flow has **explicit maintainer approval as reported by the contributor**, but not executed: use a dedicated installed Testnet-only wallet, select an existing distinct contract recipient, small 0.1 XLM transfer, derive native SAC, simulate, personally review addresses/amount/fees/expiry, sign in wallet, save, explicitly submit, then check original hash until independently verified. Record only approved public hash/ledger and exact matching result or a redacted outcome, never signed envelope, private key or recovery phrase. No approval of Mainnet or arbitrary token transfers. Keep #98 open until real live evidence is obtained and reviewed. No live wallet access in this runner; no synthetic test result is described as a real transaction.
- Next: review the exact branch, complete live #98 smoke with the installed wallet, record the independent evidence and only then include the #98 closing keyword. Review CI on the exact PR head. #99 belongs to its separate branch and is outside this follow-up.

## 2026-12-19 — Maintainer corrections for PR #107 (local validation passed)

- The maintainer authorized completing and merging the existing contributor PR and explicitly deferred real test-anchor sign-in and real-phone scan evidence. Both observations remain **unperformed, not passed**. Follow [PR107_MANUAL_FOLLOWUP.md](PR107_MANUAL_FOLLOWUP.md); no live wallet, funded path transfer, token exchange or phone operation was performed. No Drips allocation is claimed.
- Branch `review/pr107-20261219` continues Aabidah-06's original head `bb4fa3973123edcb72e0062da8882401d4311558`, main base `0e72d3b6764d83d84b4e04fa65e73a84b3a6b6b1`. Original history and assignments remain intact; a normal push and expected-SHA merge follow green exact-head CI. This entry records local reviewed code, not a completed merge or deployment.
- Shared `src/lib/async/bounded.ts` covers complete read deadlines, cancellation and streamed response caps. `path-readiness.ts` supplies fresh reserve/liability/trustline-capacity/memo/signer/sequence/fee checks for preview and pre-broadcast. Path attempts preserve uncertain envelopes, require finite later-ledger proof for expiry, bind clearing to the independently resolved current attempt under the account lock, and expose opaque exact path evidence to `VerifiedPathReceipt.tsx`. Signing, saving and submission remain separate actions; legacy readers and all payment/claim/batch/path interlocks stay intact.
- Anchor reads are explicit, bounded and strictly parsed, with coherent exact SEP-24 limits and fees. Challenge checks remain separate from payment signing; memory-only tokens and late callbacks clear on context changes/cancellation. Camera permission, acquisition/play/detector failures, scan, cancellation, pagehide/visibility and unmount release all tracks, including streams arriving after cancellation. QR parity-table correction is supported by 28 independently decoded/module-compared known-answer fixtures spanning versions 1–20. Optional reference tools live outside the project; no dependency or lockfile changes.
- Final local Node 22.23.3: npm ci, lint, docs links/search, npm test **316 passes, one opt-in live skip**, verifier **7**, checkout **9**, standalone MCP install/tests **5** (including import-graph boundary), Next typegen, tsc --noEmit, production build, whitespace check and all **129 browser tests** passed. Browser tests used Playwright 1.56.1 / Chromium 141.0.7390.37 revision 1194 in supported Debian 12 with external networking disconnected; wallets/anchors/Horizon/cameras are deterministic fixtures. Earlier focused browser run found a misleading readiness error label; corrected before the full passing run. No live compatibility is inferred.
- Roadmap, public docs, ADR-017–020 follow-up and Wave decision log distinguish code, fixture results, manual deferrals and rewards. Local per-criterion report: `/home/ali/Desktop/feyo-pr-reviews-2026-12-18/new-prs/PR-107-final-20261219.md`; logs: `merge-logs/107-maintainer-fixed-20261219` alongside it. Current-next step: push without rewriting contributor history, observe exact-head GitHub CI, merge with an expected-SHA guard, then verify merged-main CI/deployment and issue closure/assignee. Confirm reward allocation separately in Drips; do not mark the deferred manual evidence successful.


## 2026-12-19 — PR #107 conflict resolution (Aabidah-06)

- Existing PR branch `feat/wave-12-issues-92-95`, contributor parent `32b55695f322bc66f8278fbbf4cebfcc7c3c9d7c`, integrated with upstream main `0e72d3b6764d83d84b4e04fa65e73a84b3a6b6b1` in a two-parent merge, preserving both histories. This is a contributor-branch update, not an upstream merge or deployment.
- Preserved path payments, SEP-10/24, policy-gated MCP proposals and QR request/receipt work alongside upstream muxed addresses, claims, account statements, backup, checkout, batch and inspector features. Ordinary payments, claims, batches and paths now share all four attempt keys under the existing per-source lock; encrypted backup uses the path record validator and refuses conflicting restores. Added deterministic regression cases for persistence, submission and restore interlocks.
- Corrected the locked Stellar SDK's SEP-10 client account field, ES2017-compatible exact BigInt arithmetic, Web Lock result typing, lint issues, duplicate account-context React keys, mobile address wrapping, ADR numbering and generated documentation search data.
- Local validation: root npm ci succeeded (initial Node 24.24.0); validation used pinned Node 22.23.3. ESLint, docs links/search, Next type generation, TypeScript, production build, 289 offline unit/component passes (one opt-in live skip), verifier (7), checkout (9), standalone MCP (4), and all 109 browser tests (Playwright 1.56.1, Chromium 141.0.7390.37 revision 1194; four workers) passed. GitHub exact-head checks are separate and remain to be observed. No real wallet signing, funded path payment, live anchor authentication, phone scan, security review or Mainnet activity was completed by this conflict-resolution work.
- Next: verify the pushed branch is mergeable and observe GitHub Actions; retain the manual acceptance gates for #92–#95 and maintainer review before closing issues.

## 2026-12-19 — Maintainer safeguards and acceptance review for PR #109 (local gates passed)

- Branch `review/pr109-20261219` continues contributor head `36beb5727643fddcfd750dacf6b3477fd3a11a9c`, based on main `031b334de313318ddbfe383f9dd754693613f9ab`. The maintainer authorized reviewed merges. No merge or deployment is claimed in this entry.
- Read AGENTS/CONTRIBUTING, living roadmap/ADRs, architecture, SECURITY and issues #101/#102/#103/#105 with discussions. Baseline Node 22.23.3 passed app gates but verifier and checkout package setup failed; pinned browser baseline passed 101 tests and timed out one wallet connection. GitHub CI run 50397847192 failed at verifier setup.
- Corrected checkout hard lifetime, canonical request snapshot, history-cap disclosure and pagehide tests. Out-of-tree package fixtures now use the root lock's exact SDK dependency closure with offline npm ci, avoiding local-source prepare hooks. Added a real outside-consumer checkout TypeScript check.
- Batch persistence, submission/reconciliation/clearing and backup now share classic payment/claim account locks and recognize all attempt keys. Strict stored source/display validation, fresh reserve/liability/memo/signer/sequence/fee/readiness checks, bounded reads, read-only recovery, independent operation identities, opaque resolution and guarded expiry prevent unsafe replacement. Signing/saving and submission are separate actions. UI guards context changes, cancellation and storage events; full saved rows/totals survive reload. Muxed receipt and draft summaries retain base G-address and full integer ID.
- Added deterministic regression coverage for the private review findings and browser upload/review/sign/save/reload/submit/receipt flows, including lost POST response and M-address base-only mismatch. Seed reports distinguish global replay seed from derived property seed. No parser was weakened and no dependency was added.
- Full local Node 22.23.3 validation passed: npm ci, lint, docs links/search, npm test (275 passed, one opt-in live skip), verifier package (7), checkout package (9, including outside-consumer types), standalone MCP install/tests (2), Next typegen, TypeScript, production build, all 109 browser tests and whitespace check. Browser validation used Playwright 1.56.1 / Chromium 141.0.7390.37 revision 1194 in supported Debian 12. Default seeded fuzz properties took 0.611 seconds summed within the 33.8-second full unit command; seed replay/shrink regression passed. Logs and per-criterion review are under `/home/ali/Desktop/feyo-pr-reviews-2026-12-18/merge-logs/109-maintainer-fixed-20261219` and `new-prs/PR-109-review-20261219.md`. Exact-head GitHub CI and merge remain pending. All signing uses generated in-memory fixture keys; no external wallet, funded transfer, SDK publication, Mainnet or deployment action was performed for this validation. Real extension and network evidence remain separate.
- Next: finish all requested local/package/browser checks, complete per-criterion review, push without rewriting contributor history, require green exact-head GitHub CI, merge with an expected-SHA guard and observe merged-main CI/deployment.


## 2026-12-18 — PR #109 merge-conflict resolution

- Branch `EcstaceeLOR:feat/issues-101-102-103-105` (PR #109), original head `2d352879afc79223f59de52301858ca862eef4fc`, integrated upstream main `031b334de313318ddbfe383f9dd754693613f9ab` (including merged PRs #108 and #110). Preserve both histories; this contributor-branch update does not merge or deploy the PR.
- Resolved overlapping workspace navigation and unsigned preview account reads. Both batch payout and XDR inspector routes remain available on desktop and through the existing menu on tablet/mobile. Both Horizon and RPC account reads receive the selected asset and base G-address; the unsigned envelope retains the exact muxed M-address. Added an issued-asset RPC/muxed-preview regression and combined navigation coverage. Regenerated the docs search index and updated browser selectors for the changed recipient label and exact batch row.
- Local Node 22.23.3: 260 unit tests passed, one opt-in live test skipped; checkout (5), verifier (7), MCP (2), lint, documentation link/search, TypeScript/typegen, production build and whitespace checks passed. The pinned Chromium 141.0.7390.37 run passed 100 of 101 browser tests after selector fixes, with one tablet overflow failure; the subsequent CSS-only fix rebuilt successfully and its focused navigation/overflow suite passed 17 tests. Final GitHub CI and maintainer review are separate.
- No real wallet or live Testnet submission was performed. The existing batch attempt implementation uses a separate lock/storage record from classic payment and claim attempts; cross-attempt coordination and backup coverage warrant separate maintainer review before release. This conflict resolution is not an acceptance audit of #101, #102, #103 or #105 and does not change their closure claims. Testnet only.



## 2026-12-18 — Maintainer review of PR #110

- Reviewed contributor head `bc444859f3e10c6e1e924cbe8b39b8ff4b45d4a6` on merged-main base `3600dfff31f3547ee9e849191eb6a18b7edc044a`, including issues #97–#100, encrypted records/restore coordination and RPC normalization/fallback. Maintainer authorized reviewed merges; this documentation follow-up preserves contributor history and must pass final-head CI before merge.
- Corrected PR completion scope to #100 only. #97 and #98 contain standalone helpers without shared-account/contract wallet signing, durable attempts, broadcast or independent settlement verification. #99 supplies a limited native portfolio and explicit recipient/preview reads; timeout fallback, full signer/portfolio equivalence, complete source-ledger display and recorded network fixtures remain open. Keep #97–#99 open. Existing single-key Horizon signing/submission/verification checks remain enforced.
- Exact Node 22.23.3 local checks are running. npm ci, lint, both docs checks and 235 unit tests (one opt-in live skip) passed. Extra deterministic review probes confirmed signed-claim backup round-trip, existing-opposite-attempt blocking, stale-preview refusal without writes, and rollback after a one-time storage failure. Ordinary signed-payment backup coverage is in tests/payment-attempt.test.ts; fresh-profile browser restoration is tested separately.
- No live wallet signature, multisig payment, SAC transfer, funding, Testnet submission or Mainnet action was performed. Helpers and RPC fixture coverage do not establish those unfinished payment flows. Password/file stay local; existing unresolved attempts are not overwritten. Catastrophic storage failure remains subject to the previously documented nontransactional browser-storage limit.
- Next: finish all requested local/package and supported pinned-browser checks, require green GitHub CI on the final exact head, then merge and observe merged-main CI/deployment separately. No merge or deployment is claimed in this entry. Local per-criterion review/probe artifacts are under `/home/ali/Desktop/feyo-pr-reviews-2026-12-18/new-prs/`; logs use `merge-logs/110-original`.


## 2026-12-18 — Contributor branch issues #97–100 (work in progress)

- Branch `Mariam1906:feat/issues-97-100`, upstream base `3600dfff31f3547ee9e849191eb6a18b7edc044a`. No PR, merge or deployment is claimed.
- #100: local password-encrypted backup UI and Web Crypto service, existing recipient/payment/claim validators, restore preview and confirmation, per-account submission locks, protection of unresolved attempts. Session-only drafts are not saved. No cloud storage or recovery. Restore checks for changed records and attempts rollback on storage failure; catastrophic browser storage failure is not transactional.
- #97: standalone signature policy/combination helper, exact hashes, weight, duplicate rejection and canonical order. Still needs shared-account preview, package/wallet UI, durable multisig attempts and fresh broadcast guard.
- #98: standalone SAC construction and simulation validation with exact asset contract, authorization and fee checks. Still needs contract destinations in drafts, wallet UI, versioned attempts, event verification and genuine live Testnet evidence. No live transfer performed.
- #99: RPC XDR account and explicit trustline decoding, native balance fallback with ledger and incomplete-portfolio label; recipient preflight and unsigned previews can use explicit trustline/account/memo ledger keys and RPC inclusion-fee estimates after Horizon network/5xx failures. Signing and submission still use the original Horizon safety checks. RPC cannot enumerate unknown trustlines; full portfolio/signer support, timeout fallback and recorded network fixtures remain open.
- Validation so far on exact Node 22.23.3: 235 offline test passes, one opt-in live skip; lint, docs link/search checks, production build and Next type generation/typecheck passed. Prior full pinned Chromium run passed 97 tests and the focused run passed 15 tests including native-balance RPC labeling; complete browser rerun for preview/readiness fallback is pending.
- Next: complete payment integration, then rerun tests and supply full acceptance evidence. Keep #97–99 open until their criteria are proven. No dependencies added.



## 2026-12-18 — Maintainer review of PR #108

- Reviewed contributor head `b61a1afcfe5dbd8e0d92180b8a4d391834a72864` against main `7d63661`, reading issues #90, #91, #104 and #106 and inspecting the XDR, claim authorization/storage/submission and statement boundaries. This follow-up preserves contributor history. The maintainer authorized merging reviewed contributions; local and GitHub checks on the final head must pass first.
- PR closing keywords now apply only to #90 and #91. #104 is a proposal, with no approved dependency or passkey implementation, and stays open. #106 stays open for pool-revocation attribution and complete recorded-fixture acceptance; unknown effects already prevent a false reconciled result. No feature completeness is inferred from proposal documentation.
- Claims use one exact claimClaimableBalance envelope, separate human signing/submission, same-account Web Locks, durable attempt identity before POST, exact envelope/hash evidence and conservative unresolved recovery. Existing classic payment persistence and broadcast refuse saved claim attempts. No live claim, passkey creation, wallet signature, funding or transfer was performed by this review.
- Node 22.23.3 local validation is running, using supported Debian 12 and locked Playwright/Chromium for browser checks. The original-head Docs Search workflow failed during GitHub checkout connectivity, before source checks; that infrastructure failure is not a passing CI result. Require fresh green CI after this documentation follow-up. Review logs and separate acceptance/safety matrices are retained locally under `/home/ali/Desktop/feyo-pr-reviews-2026-12-18/`.
- Next: finish all requested local checks, verify final-head CI, then merge only the inspected head. No merge or deployment is claimed in this entry. Keep #104/#106 open and coordinate future signed transaction types with these per-account attempt guards.



## 2026-12-18 — Contributor branch issues #90, #91, #104, #106

- **Branch:** `adebimpeabdulkabir6-boop:feat/90-91-104-106-stellar-safety`, based on `Feyo-Protocol/feyo@7d63661a0d53ae3a77c73ec7c7ee748b65a8a798`. The original branch head `356fc449e5a2077bce2c0f419fbe38fc85a8c1c1` has a follow-up implementation; upstream review, merge and deployment are not claimed.
- **#90:** local-only XDR inspector under `/app/inspect`, with classic operation descriptions, all 24 real SDK-produced operation fixtures (including each of the seven revoke-sponsorship variants), signer and account-merge warnings, fee-bump outer/inner details, and browser keyboard/injection cases. No signing, submission, storage or automatic ledger reads.
- **#91:** claimable balance pagination, exact predicate boundary handling (Horizon absolute ISO/epoch; relative timestamps require known creation time because Stellar Core normalizes them), one-operation review, independent wallet signing, per-account lock and persistence, explicit submission and exact-envelope/hash reconciliation. The read-only list shows full issuer and warns about spam; sign and submit recheck network, account, condition, fees, reserve, exact authorized trustline/capacity and sequence. No new dependency. #77 must coordinate its own trustline attempts using the same account lock and claim/payment guards; it is independently open and not implemented here. No live claim was performed.
- **#106:** Testnet account statement UI, UTC date range, exact integer stroops, bounded cursor paging for effects and transactions, fee payer/accounting including failed transactions, per-asset opening/closing reconstruction against an independently observed snapshot ledger and CSV. Deposits, withdrawals, trades, payment and claim effects avoid double counting. **Known gap:** reserve revocations require affected-trustor attribution, which cannot be inferred from the operation source; mark them not understood, avoid claiming reconciliation, and keep #106 open for complete support. Fixtures are synthetic Horizon-shaped data, not live recorded ledger history.
- **#104:** contributor confirmed the maintainer has not approved the candidate smart-account dependency. `docs/SMART_WALLET_APPROVAL_PROPOSAL.md` remains a proposal only. Prior attempt to post it to issue #104 returned HTTP 403; the contributor must post it and obtain written approval. No dependency, WebAuthn enrollment, deployment or live wallet creation was attempted.
- **Validation:** exact Node 22.23.3, npm dependencies fetched in this environment, pinned Playwright Chromium 141.0.7390.37 / revision 1194. npm ci succeeded under the environment's initial Node 24.24.0; subsequent local checks used exact Node 22.23.3. Lint (no project warnings/errors), both docs checks, Next typegen, tsc --noEmit, production build, git diff --check, 223 offline unit passes (1 opt-in live skip), 7 verifier passes, 2 standalone MCP passes, and 96 pinned-browser tests passed; after the final claim review/cancellation and CSV guard changes, the production build, lint/types/docs and all 9 focused browser scenarios were rerun successfully. All network and wallet tests used deterministic fixtures. GitHub CI remains pending until the PR is opened. No live signing, funding or submission was performed.
- **Next:** review and CI for current fork contribution; complete pool revocation attribution and fixture evidence before closing #106, and obtain written approval before resuming #104. Use closing keywords only for criteria met. Do not claim a merged/deployed release before upstream review.

## 2026-12-18 — Aabidah-06 strict-receive signing and recovery (#92)

- Dedicated XDR decoder, unsigned builder and wallet signing checks for the
  exact quoted source, destination, asset path, sendMax, fee, sequence and
  validity window. Signing never automatically submits.
- Added v3 signed path-attempt storage and exact-hash ledger reconciliation;
  actual source debit must remain below reviewed sendMax, and the recipient's
  received asset amount must match exactly. A 404 is inconclusive. A later
  closed Testnet ledger and second 404 are required to mark expired.
- The existing v1/v2 ordinary payment attempt protocol is unchanged except
  for checking for unresolved v3 attempts under the same source lock.
- UI, browser and integration checks are still outstanding. No live Testnet
  path payment was performed.

## 2026-12-18 — Aabidah-06 path quote integration (#92, preliminary)

- The first path-payment module strictly queries only Testnet Horizon
  `/paths/strict-receive`, validates both native/issued asset identities
  and route membership in the payer's held assets, and computes an exact
  integer-stroop maximum from a user-set slippage limit capped at 5%.
  Quotes expire in 30 seconds. Fixture tests cover two route kinds,
  malformed route data, missing routes and expiry.
- This is **not yet a complete path-payment implementation**. Signing,
  saving attempts, verified independent settlement and browser review still
  need implementation and acceptance tests before closing #92.
- No live routes, wallet signature or Testnet transfer were performed.

## 2026-12-18 — Aabidah-06 test anchor integration (#93)

- Added `src/lib/anchors/sep10.ts`, `sep24-info.ts` and
  `TestAnchorPanel.tsx`: fixed test anchor origin, SEP-10 challenge validation
  with the official SDK, an explicit wallet challenge signature separate from
  payment signing, in-memory token and read-only SEP-24 information.
- Wallet adapter checks account/network before and after user approval.
  Panel unmounts on disconnect and account changes to drop its token.
- Branch is not merged/deployed; full fixture suite and a real wallet/anchor
  test have not been observed. Safety review is required before merging.
- Do not claim deposits or withdrawals work; all are explicitly outside scope.

## 2026-12-18 — Aabidah-06 QR request/receipt work (#95)

- Adds offline QR v1/v2 request and receipt rendering, a click-activated
  Barcode Detection camera scanner, strict same-origin request/receipt
  parsing and camera track lifecycle cleanup. Permission policy now allows
  `camera=(self)`, while microphone and geolocation stay denied.
- The encoder was compared locally with Python QR reference matrices and
  phone-length samples; a real phone scan and full Next/Playwright CI have
  NOT been performed. This contribution is not merged or deployed.
- No camera images are retained/uploaded; scanning only opens the ordinary
  review or read-only receipt validation.
- Remaining: exact Node 22.23.3 CI and browser fixture coverage, and
  acceptance evidence of a real phone scan. #92 and #93 also remain open.

## 2026-12-18 — Aabidah-06 contribution, wave issue #94 (on combined #92–#95 branch)

- Branch `Aabidah-06:feat/wave-12-issues-92-95` is based on upstream
  `7d63661a0d53ae3a77c73ec7c7ee748b65a8a798`. This entry documents
  work being contributed, not merged or deployed.
- Implemented a policy-gated standalone MCP proposal tool: exact-decimal
  validation, public recipient and asset allowlists, per-asset maximums,
  mandatory append-only audit before link delivery, and existing untrusted
  payment-request URLs with a visible agent warning.
- No wallet SDK, signing API, transaction building or broadcasting is imported
  by the proposal module. The agent note is plain text and never logged.
- Added official SDK-client tests for valid/denied/disabled proposals; full
  Node 22.23.3 CI, browser checks and manual wallet validation have NOT yet
  been observed. Do not claim them passed.
- Issue #94 implementation requires review; issues #92, #93 and #95 still
  require substantial separate implementations before this single branch can
  honestly claim to close all four. Next: implement and verify those scopes,
  run all repo checks and obtain CI on the final exact head.

## 2026-12-18 — Final combined maintainer validation before PR #89 merge

- PR #88 merged as `3367b33c45d467cedebfb53f1676e15fa6021dc0` after all local checks (184 unit passes, one opt-in live skip; 7 verifier tests; 76 pinned-browser tests) and green revised-head CI. Its merged-main CI also passed.
- PR #87 merged as `6ca3b030e04c3c1321c22fc49a50b1b696646ff5` after all local checks (195 unit passes, one opt-in live skip; 7 verifier tests; 85 pinned-browser tests) and green revised-head CI/Docs Search at `fbf23086b1df698fa154347cd8ce0edc77d0c02d`. Real Freighter connection under production CSP remains deferred by explicit maintainer authorization, not passed.
- PR #89 implementation head `8f18599cdd45747ca5fe7583cebee2e538df5951` includes both reviewed contributions. On exact Node 22.23.3, npm ci, lint, docs links/search, npm test (199 passed, one opt-in live skipped), verifier tests (7), standalone MCP install and SDK-client tests (2), Next typegen, TypeScript, production build, all 87 browser tests, and git diff --check passed. Browser evidence uses pinned Playwright 1.56.1 / Chromium 141.0.7390.37 revision 1194 in supported Debian 12, not a system-browser substitute.
- Logs are retained locally under `/home/ali/Desktop/feyo-pr-reviews-2026-12-18/merge-logs/89-integrated/`; earlier PR runs use `88-fixed` and `87-integrated`. Browser/network responses are deterministic fixtures. Only the previously published public hashes were read from live Horizon; this review performed no wallet signing, live harness funding or transfer.
- This follow-up incorporates merged main and records completed validation; its new GitHub CI must pass before merge. PR #89 is not yet claimed merged or deployed here. Keep issue #79 open until a real Scopuly Testnet extension check is recorded. Next action: require green CI on the final head, merge #89, then verify merged-main CI and deployment status independently.

## 2026-12-18 — Maintainer review of PR #89

- Reviewed contributor head `ff00fb9` against `8a69568`, including issues #79–#82, wallet/signing and receipt boundaries, the standalone MCP package and manual-only live workflow. Maintainer authorized merging reviewed contributions; this local branch preserves contributor history.
- Added the standalone MCP install/client tests to required CI, so the root build cannot silently omit that package's security checks. Adapted Scopuly's documented rejected-promise error shape to the shared signing result without echoing raw provider messages; contract assertions cover a declined promise as well as result-object rejection. The official provider API confirms the active-account/network and sign-only methods used here.
- The standalone MCP tests passed 2/2 with a real SDK client and fixture fetch. The PR's public native-XLM hash `fd94780823b706f2e77a37f35ebb13fb7b46e8384180a497e36e8bf1c76aa247` and issued FEYO hash `7bd870bbed9ba5f576783b1c1719bb74c3c26aafdd1320e41eda34e60d9aab94` were independently read from Testnet Horizon: both successful, each a classic 1.0000000 payment with matching hash and successful operation. This read-only observation does not repeat the harness or establish real-extension signing.
- Real Scopuly extension validation remains unperformed. Keep #79 open for that manual acceptance evidence even if its experimental implementation merges; #80–#82 can close after complete combined checks and CI. No live script, signing, funding or submission was invoked by this review.
- PR #88 merged at `3367b33` after revised-head green CI and 76 local pinned-browser tests. Local integration now includes its corrections and PR #87’s conflict/metadata-policy safeguards.
- Combined unit tests now pass 199 tests with one opt-in live test skipped; no test assertions were weakened when reconciling existing Freighter and multi-wallet fixtures. Receipt, signer, exact-issuer and saved-attempt checks are retained.
- Next: finish combined Node 22.23.3 checks and supported pinned-browser tests, then merge only the tested head after green CI. Record merge/deployment separately.

## 2026-12-18 — Maintainer review corrections for PR #87

- Maintainer authorized merging reviewed PRs and explicitly deferred the real Freighter production-CSP check until later. That manual check is not performed or passed; mocked wallet tests remain the available compatibility evidence. Merge/issue completion is authorized with this documented deferral, subject to code fixes and green CI.
- Local `review/pr87-maintainer-fixes` continues contributor head `cf1c882` on base `8a69568`. Unresolved RPC conflicts now survive checking, unavailable, malformed and missing-history retries; only fresh agreement or changed input clears the warning. A browser regression exercises conflict → unavailable → confirmed.
- Local integration includes corrected PR #88 at `0251a45` and preserves its v2 requests, incoming-panel cancellation and verifier package. RPC conflict and incoming-prefill changes coexist; contact warnings remain in typed and linked-request flows. A shared metadata-origin policy enables only `https://testanchor.stellar.org` in both CSP and the optional domain checker; other domains return inconclusive without fetching. The public Testnet reference TOML was inspected read-only. Unit tests passed 195 with one opt-in live test skipped; the complete revised-head check run follows.
- Reconcile this branch with corrected PR #88 before merge. Keep a narrow connection policy for informational issuer metadata; unknown origins must return could not check without weakening signed-attempt protections. Revised local and GitHub checks are pending. No live signing or transfer was performed.

## 2026-12-18 — Testnet payment safeguards (#83–#86)

The fork branch `phemysam1:feat/payment-safety` starts at upstream `8a69568`. The follow-up to `52df4e0` on [PR #87](https://github.com/Feyo-Protocol/feyo/pull/87) bounds RPC cancellation even if the transport ignores abort signals. Review, upstream CI, merge and deployment are unconfirmed. The earlier snapshot below describes the baseline.

- `src/lib/stellar/rpc-cross-check.ts` and PaymentVerification add an optional second read. See ADR-013 for history, conflicts and the unchanged Horizon receipt boundary.
- `src/lib/stellar/signers.ts` protects preview, signing and submission. The source account must authorize a payment with its own key alone. A blocked broadcast leaves the saved attempt intact.
- `src/proxy.ts`, Next config and the root layout apply a fresh CSP nonce with dynamically rendered HTML. Check hosting performance and cache behavior before release.
- `src/lib/payments/contacts.ts` and Recipients add local-only notes and lookalike warnings to the draft and request review. No new dependencies, wallet permissions or submission endpoints.
- Node 22.23.3 locally passed lint, both docs checks, type generation, TypeScript, production build and whitespace checks. Offline tests passed 175 with the opt-in live test skipped. Pinned Playwright Chromium passed all 69 production tests.
- Next, verify a real Freighter Testnet connection under the production CSP and record the result on the PR. Browser wallet tests used a mock. No real signing or submission was performed.

## 2026-12-18 — Maintainer corrections before PR #88 merge

- Maintainer authorized reviewed PR merges. Local branch `review/pr88-maintainer-fixes` continues contributor head `9179e3c` (base `8a69568`) without rewriting its history; no merge or deployment is claimed yet.
- Incoming payment reads now have one 10-second deadline for fetch and response-body reading, including transports that ignore abort. A Cancel payment lookup control releases the UI and ignores late results. Verifier README now states at least one matching operation and identifies the selected operation rather than claiming uniqueness. Proposed roadmap/ADR entries record v2 links, read-only reconciliation and package boundaries.
- Node 22.23.3 unit checks passed 184 tests with one opt-in live test skipped; verifier package checks passed seven tests. Lint, both docs checks and types passed. Full production build/browser validation and revised-head GitHub CI are being completed before merge. Initial build encountered generated-cache ownership from the earlier container run; only generated cache ownership was corrected, and browser runs now use the workspace user.
- No live wallet signing, funded transfer, npm publication or Mainnet work was performed. Real wallet/network integration evidence remains separate from fixtures.

**Snapshot:** 2026-12-12. **Repository:** https://github.com/Feyo-Protocol/feyo. **Website:** https://feyo-silk.vercel.app/. **Public app:** https://feyo-silk.vercel.app/app. **Public docs:** https://feyo-silk.vercel.app/docs. **Rules:** `/AGENTS.md`, `/SECURITY.md` and `/CONTRIBUTING.md`.

> **IMPORTANT: State is date-scoped.** [PR #56](https://github.com/Feyo-Protocol/feyo/pull/56) merged on 2026-12-05 with passing merged-main CI and Vercel production deployment; a receipt for the previously verified native-XLM Testnet transfer was observed in production. [PR #57](https://github.com/Feyo-Protocol/feyo/pull/57) merged the documentation handoff at `c7aac28`; merged-main CI and Vercel deployment passed. PR #59 merged the issued-asset implementation on 2026-12-12; real-wallet issued-asset evidence and independent security review remain outstanding. PR #61 contains the combined request integration; its GitHub record supplies the final merge/deployment status. The first Drips appeal was submitted on 2026-11-30 and remains pending in the last verified log; see `docs/WAVE_LOG.md`. Confirm GitHub and the worktree before treating this snapshot as current.

## 2026-12-18 — Issues #70–#73 combined branch `feat/testnet-payments-issues-70-73`

- **State:** One branch and one PR close #70, #71, #72 and #73. The per-issue notes below were written as each part was built; the counts in them are for that part alone. No merge or deployment is claimed.
- **Combined validation (local, Node 22.23.5):** `npm test` 182 passed with 1 opt-in live test skipped (165 existing + 17 new); `npm run verifier:test` 7 passed; lint, docs links/search, `next typegen` + `tsc --noEmit` and production build passed; browser suite 75 passed (62 existing + 13 new) with the preinstalled Chromium via `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, not the CI-pinned install. PR CI must confirm. Fixtures only; no live Horizon, issuer domain or funded wallet was used.
- **Next:** PR CI and review; then user-controlled Testnet smoke checks of an issued-asset request, the incoming list and the domain check before any deployed-behavior claim.

## 2026-12-18 — Issue #72 issued-asset payment requests (branch `feat/testnet-payments-issues-70-73`)

- **Scope:** Version 2 request links (`v=2&network=testnet&code&issuer&to&amount`) for one exact issued asset. Version 1 XLM links parse and serialize exactly as before, and XLM requests are still created as v1. The creator offers XLM or an issued asset; the payer view shows the code and full issuer.
- **Safety:** Links are untrusted and rejected, never repaired: unknown versions, missing/duplicate/extra fields, empty segments, invalid or `XLM` issued codes, invalid issuers, invalid amounts and links over 512 characters. The requested asset is selected only when the connected wallet holds the exact code and issuer, rechecked on every connect, disconnect or account switch; a same-code, different-issuer balance is never used and the payer is told why. The workspace no longer silently falls back to XLM when a selected asset is unavailable; draft creation is refused instead. Opening a link creates no draft and makes no wallet or Horizon write.
- **Validation (local, Node 22.23.5):** `npm test` 168 passed; lint, `next typegen` + `tsc --noEmit`, docs links/search and production build passed; `npm run test:browser` 67 passed with the preinstalled Chromium build via `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` (not the CI-pinned install). PR CI must confirm. No funded wallet or live issued-asset request was tested; trustline creation and Mainnet remain out of scope.
## 2026-12-18 — Issue #70 SEP-1 issuer domain check (branch `feat/testnet-payments-issues-70-73`)

- **Scope:** `src/lib/stellar/asset-domain.ts` reads the issuer's Testnet `home_domain`, validates it as a plain lowercase ASCII host before building a URL, and uses the SDK `StellarToml.Resolver` (HTTPS only, 0 redirects, 10 s timeout, 100 KB limit) to look for an exact `CURRENCIES` code and issuer match. Typed results: linked, not listed, no domain, issuer not found, unavailable, malformed, cancelled. `AssetDomainCheck` runs only on request, in the `/app` asset field and the issued-asset unsigned preview, keyed by asset and wallet context; late answers are discarded.
- **Safety:** Neutral wording ("Listed by example.com"), never verified/safe/official. Information only; it does not gate drafts, previews or signing. TOML text is compared, never rendered. Unavailable is reported as "could not check".
- **Validation (local, Node 22.23.5):** `npm test` 174 passed (9 new, using the real SDK resolver with a stubbed fetch, including oversized, invalid TOML, redirect, HTML-in-field, lookalike and cancellation cases); lint, `next typegen` + `tsc --noEmit`, docs checks and production build passed; browser suite 66 passed with the preinstalled Chromium via `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, including linked, not listed, unavailable and late-answer tests. No live issuer domain was fetched. PR CI must confirm.
## 2026-12-18 — Issue #71 incoming payments (branch `feat/testnet-payments-issues-70-73`)

- **Scope:** `src/lib/stellar/incoming-payments.ts` reads `/accounts/{id}/payments?order=desc&include_failed=false` from Testnet Horizon with cursor paging, strictly parses successful incoming classic `payment` records (operation ID, hash, sender, exact amount string, code and issuer, time), and counts outgoing, path payment, account creation, failed, other and malformed records. `IncomingPayments` adds a read-only `/app` panel with load, load more, refresh, an exact asset-and-amount filter and **Open in Verify**, which only pre-fills `PaymentVerification`.
- **Safety:** Wording is "Matches this amount and asset", never "invoice paid"; all matches are shown. Matching compares stroops (`BigInt`) and code plus issuer. Rows are not receipts. The panel is keyed by account/network context and ignores late responses.
- **Validation (local, Node 22.23.5):** `npm test` 170 passed, 1 opt-in live skipped (5 new: parsing, left-out/malformed counts, cursor paging with a new arrival between pages, Horizon states, matching); lint, `next typegen` + `tsc --noEmit`, docs checks and production build passed; browser suite 66 passed with the preinstalled Chromium via `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, including paging, filtering, Open in Verify and account switching. No live Horizon data was read. PR CI must confirm.
## 2026-12-18 — Issue #73 verifier package (branch `feat/testnet-payments-issues-70-73`)

- **Approach (one source of truth):** `packages/verifier/index.ts` only re-exports `src/lib/stellar/payment-verification.ts`. `tsc -p packages/verifier/tsconfig.json` (root `npm run verifier:build`) compiles that entry and the modules it imports (`money`, `address`, `network`, `result`) into `packages/verifier/dist` (git-ignored). No file was moved or copied, so the app and other open branches are unaffected.
- **Package:** `@feyo/testnet-payment-verifier`, `private: true`, version `0.0.0-development` (no publishing, no release version chosen). CommonJS with declarations; `@stellar/stellar-sdk` ^17.3.0 is a peer dependency. Public API: `prepareTestnetPaymentVerification`, `verifyTestnetPaymentWithTimeout`, `createTestnetHorizonVerificationClient`, `isVerifiedTestnetPaymentEvidence`, `DEFAULT_VERIFICATION_TIMEOUT_MS` and result/evidence types. README documents install, a Node example, every result status, the limits of a result, and the in-memory `WeakSet` trust rule.
- **Test:** `npm run verifier:test` builds, `npm pack`s, installs the tarball offline in an OS temp folder (peer SDK symlinked from this checkout, no registry or Stellar network), checks the exact packed file list and absence of React/Next/wallet/signing code, runs verified/failed/not found/mismatched/unavailable/malformed through the package entry with a mocked fetch, checks that copied, JSON and other-installed-copy evidence is not trusted, runs the README example as ESM, and type-checks a TypeScript consumer. CI runs it before `next typegen`.
- **Validation (local, Node 22.23.5):** `verifier:test` 7 passed; `npm test` 165 passed, 1 opt-in live skipped (unchanged); lint, `next typegen` + `tsc --noEmit`, docs checks and production build passed; browser suite 62 passed with the preinstalled Chromium via `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. PR CI must confirm.

## 2026-12-18 — Proposed Testnet tools (#79–82)

- Branch `Aduunbarin/feyo:feat/testnet-tools` starts at upstream `8a69568`. Implementation through `bda8626` adds wallet selection with shared signing checks, a standalone read-only MCP server, receipt links checked against fresh ledger evidence, and an opt-in payment harness with a manual workflow.
- Local Node 22.23.3 checks passed for lint, types, docs links and search, 169 deterministic tests (one opt-in skipped), two MCP client tests, production build and 64 Chromium tests. Wallet providers were mocked. A separate live Testnet run with ephemeral signers verified [XLM](https://horizon-testnet.stellar.org/transactions/3e208f995b338e7f109d5af3eb69a7ecc836c78306dc2351d8d336c346c5ff21) and [issued FEYO](https://horizon-testnet.stellar.org/transactions/b4e13c558ca4d989417291d1b26a224070837db3d72fa187b4ff87b13b65d68e) and refused all four negative cases. Testnet resets may remove these records.
- Next, follow the [manual wallet check](../src/wallet/README.md) with a real Scopuly extension before claiming compatibility. Confirm Testnet availability and signer metadata. Review the account reset boundary and remember that shared links reveal both addresses. Check upstream CI separately. No independent audit, merge or deployment is claimed.

## 2026-12-12 — Deployed release observation and public-claims correction (Issue #62)

- **Verified release:** PR #59 merged at `f711393`; PR #61 merged at `2d94b39bf4d6cfb5d87b20b6cec822bd62f07b25`. [Merged-main CI](https://github.com/Feyo-Protocol/feyo/actions/runs/48936625909) passed all gates, including 165 deterministic tests (one opt-in live skipped) and 62 pinned-Chromium browser tests. GitHub's Vercel commit status reported success. Production `/app/requests` returned 200; a browser created a 0.1 XLM request with a synthetic test address, opened its payer view and imported exact details. Zero Horizon POSTs occurred. `/docs/issued-assets` loaded its expected heading. These are production UI observations without a real wallet or payment.
- **Current work:** `fix/deployed-payment-claims`, based on `2d94b39`, fixes Issue #62. The public metadata/social image still denied signing and submission; the existing SEO test even required that obsolete claim. Update that regression, describe implemented Testnet behavior accurately, link the request walkthrough and merged-main evidence from README, and synchronize current documentation. Preserve historical handoff sections below as date-scoped snapshots.
- **Remaining substantive gaps:** [Issue #63](https://github.com/Feyo-Protocol/feyo/issues/63) tracks a separate scoped payment security review plus user-controlled real-wallet issued-asset and request-flow tests. No independent audit, official stablecoin identity, usage/adoption, request invoice tracking, Mainnet or bank payout is claimed. External developer feedback is not yet recorded; README now asks testers for concrete reproduction steps. No outreach message or appeal update was sent.
- **Validation/state:** On Node 22.23.3, 165 deterministic tests passed with one opt-in live check skipped; lint, docs links/search and production build passed. A local production-browser check confirmed the corrected title/description and unchanged `noindex, nofollow`. The generated social image was rendered and visually checked. No payment behavior changed, so the full local wallet browser suite was not repeated; PR CI remains required. No merge or deployment is claimed for this follow-up. Next action is check its CI, then the live tests/reviewer feedback above. A stronger application requires real evidence and continued maintenance; current appeal status remains unverified beyond the last pending observation.

## 2026-12-12 — Maintainer-approved Testnet merges

- **Authorization/state:** The maintainer explicitly asked to merge PRs #59 and #61. PR #59 merged at `f711393788cb4f2300ff58f7fcb436e423bb9350` after its existing CI and preview checks passed. PR #61 is being reconciled with that main commit and will merge only after combined CI passes. This instruction supersedes the earlier draft-only release plan; independent security review and a live issued-asset payment remain outstanding validation work, not completed evidence.
- **Reconciliation:** Keep both issued-asset and payment-request documentation/navigation, regenerate search from MDX, and preserve asset-bound attempt and request signing/verification tests. No new wallet authorization, live transfer or Mainnet behavior is introduced by merging. Requests remain native-XLM only even though the ordinary workspace supports exact issued assets.
- **Validation/deployment:** Previous final heads passed CI (#59: `ebc03d8`; #61: `543f517`). Combined-branch Node 22.23.3 checks passed: 165 deterministic tests (one opt-in live test skipped), lint, docs links/search and production build. Combined pinned-Chromium PR CI and merged-main CI/deployment must be checked separately. The shared-request browser transfer is a wallet/Horizon fixture, not a funded transfer. No Mainnet, official stablecoin or invoice-tracking claim is warranted.
- **Next work:** Check merged-main CI and production routes, run a user-controlled live issued-asset test and request walkthrough, obtain a separate security review, then use feedback to prioritize genuine contributor issues. Appeal status remains pending in the last observation.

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

## 2026-12-11 — Issue #60 Testnet XLM payment requests (development branch)

- **Branch/base/state:** `feat/testnet-payment-requests` from `main` at `c7aac285173858018ebef4f4146c141405fd1296`, scoped in [Issue #60](https://github.com/Feyo-Protocol/feyo/issues/60), pushed at implementation commit `503a996` in [draft PR #61](https://github.com/Feyo-Protocol/feyo/pull/61). Changes are not merged or production deployed. The separate draft PR #59 at `ebc03d8` has passing CI per the prior session; it still needs separate review and live issued-asset evidence. No independent review or real wallet payment is claimed for the request journey.
- **Implementation:** `src/lib/payments/request.ts` defines a bounded version-1 native-XLM/Testnet fragment format with exact amount/public-address validation and rejection of duplicate/unknown fields. `/app/requests` creates links, invalidates them on edit, handles clipboard failures and stale completions, and shows invalid links without payment controls. `Workspace` displays a full request and imports its values only after a deliberate click, leaving the form editable and preserving existing draft/review/sign/submit/verify controls. Fragment replacement remounts the workspace; internal section navigation preserves the request fragment. Documentation, roadmap and ADR-011 describe unauthenticated, reusable requests and absent invoice tracking.
- **Validation:** Node 22.23.3 deterministic tests passed 160 with one opt-in live test skipped; lint, docs links/search, types and production build passed. The full 61-browser-test suite passed with system Chrome, including the mocked shared-request signing/submission/receipt/reload path and clipboard denial/stale completion. This local browser run preceded the final mobile navigation link and paragraph spacing changes; pinned Chromium CI on the final commit remains the supported gate. Mobile creator layout was visually inspected at 375px. Initial unit execution picked up stale compiled PR #59 tests from `.test-build`; moved that generated directory aside and rebuilt before reporting the clean result. A lint error in the first clipboard guard was fixed before push. No real wallet signature, network payment or bank payout was made. GitHub checks are pending at this snapshot; inspect PR #61 before treating CI or preview deployment as successful.
- **Limits and next step:** shareable URLs are editable and linkable, not authenticated merchant identities or unique invoices. Requests may be paid repeatedly; verify prior payments outside the request. No expiry, backend store, merchant status view, issued-asset requests, memos, public API, Mainnet or agent execution. Obtain review, CI and maintainer merge approval, then run the documented real wallet Testnet smoke check before stronger live-flow claims. Deployment is a separate observation. Do not use this work as a claim of Wave acceptance.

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

## 2026-12-18 — path-review metadata integrity checks

- Stored path attempts now verify preview status is still unsigned, exact quote deadline is consistent, and preview creation is within the quote window. This is not a substitute for end-to-end CI or live Testnet signing validation.
