# Feyo — Drips eligibility and Wave operations log

**Purpose:** maintain factual, date-scoped records without changing Feyo's independent product roadmap. Source of truth for actual eligibility is the Drips maintainer dashboard, not this log. Refer to [MAINTAINER_PLAYBOOK.md](MAINTAINER_PLAYBOOK.md) and official rules before acting.

## 2026-12-22 — Original PR #186 review and merge authorization

The maintainer expressly requested resolving conflicts and merging hameedx01's original #186 for assigned issues #37, #65, #66 and #67. The resolution combines contributor head `8c6ff1929f0b60ddc0c477bb74c4c7107900f000` with current main `5805f4bc1f6b26cfcfa186cfeac7e08150446f83`, retaining original authorship and assignments. CI remains advisory by the maintainer's standing instruction. No new integrated CI run, real wallet action or live funded transfer is claimed; earlier red API-reference checks and their 519-pass/one-failure unit result are recorded in the handoff.

At this documentation commit, merge, issue closure and program processing are still to be verified. Do not infer an award from an issue assignment or promise a payout. The previous original #183 merge and #68/#69/#77/#78 closures are confirmed; Drips awarded Abdulhamees125 200 points for each, 800 total. That record is separate from #186 and its contributor.

## 2026-12-22 — Explicit maintainer acceptance for original PR #183

The maintainer authorized making CI advisory and merging Abdulhamees125's original #183 with completion of #68, #69, #77 and #78 while full browser regressions remain pending. Implementation head `3a5e205519a073e0e1c3e8521543063fcfc1454a` passed 532 unit cases (1 live skip), package/types/build checks and [70/70 repeated submission-safety cases plus three caught mutations](https://github.com/Feyo-Protocol/feyo/actions/runs/50997666890). The full core browser result is not yet successful; the pre-existing optional CLI assertion remains failed. No live-wallet or funded-transfer evidence is claimed.

Original contributor authorship and all four existing issue assignments are retained. At this documentation commit the merge, issue closure and bot point processing are still to be verified. No point award or payout is inferred from assignment or this CI-policy decision. The maintainer's explicit acceptance and precise validation limits are in [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md).

## 2026-12-21 — #156 completed after approved manual deferral

The maintainer expressly accepted the tested implementation with the genuine Testnet-order/public-hash check deferred. Original contributor [PR #182](https://github.com/Feyo-Protocol/feyo/pull/182) merged at `b3b8d6831201b1bf5fa523e362155bf66521ea49` after exact-head required CI passed. #156 closed as completed with Jiggyfavour001 retained as assignee. [The Drips bot confirms 200 points](https://github.com/Feyo-Protocol/feyo/issues/156#issuecomment-7904832536); no finalized payout is inferred. No live payment was performed or claimed, and unrelated Docker issue #158 was not closed by this PR.

## 2026-12-21 — Contributor PR #180 merged; four observed point awards

The maintainer required merging Prudentdev-xyz's original PR rather than a replacement maintainer PR. Conflicts were resolved on the original branch with all source heads preserved. [#180](https://github.com/Feyo-Protocol/feyo/pull/180) and its constituent #176–#179 are all marked merged at `c8f91a7175582ff317b7fc82aea2a188dc8e9cb1`; temporary #184 was closed without merging. Exact-head required CI and submission-safety checks passed; no local build/tests or live payment was performed.

For #155 the maintainer expressly accepted execution of the same package workflow in Feyo instead of on the contributor's fork. [Run 50745659653](https://github.com/Feyo-Protocol/feyo/actions/runs/50745659653) passed and stored both checked package tarballs with SHA256SUMS. The issue was closed as completed only afterwards. The run did not publish anything. All four issue assignments remained Prudentdev-xyz.

Drips bot notifications observed on 2026-12-21:

| Issue | Observed award | Evidence |
| --- | --- | --- |
| #152 | 200 points | [Bot notification](https://github.com/Feyo-Protocol/feyo/issues/152#issuecomment-7904098227) |
| #153 | 200 points | [Bot notification](https://github.com/Feyo-Protocol/feyo/issues/153#issuecomment-7904099270) |
| #154 | 200 points | [Bot notification](https://github.com/Feyo-Protocol/feyo/issues/154#issuecomment-7904098880) |
| #155 | 200 points | [Bot notification](https://github.com/Feyo-Protocol/feyo/issues/155#issuecomment-7904172023) |

Total observed: **800 points for Prudentdev-xyz** in the bot's Wave 12 messages. No finalized reward payout, amount, dashboard reconciliation or future-cycle acceptance was observed or promised. Earlier rejection/appeal entries below are historical and are not a current eligibility determination.

## 2026-12-19 — PR #107 maintainer completion decision

The maintainer authorized corrections on Aabidah-06's existing PR #107 and a normal merge after all code, fixture and exact-head CI gates pass. Keep the original contributor commits and issue assignment for #92–#95; maintainer follow-up commits remain visibly attributed. The maintainer explicitly deferred the real anchor sign-in and real-phone scan. These checks have not passed; [the follow-up](PR107_MANUAL_FOLLOWUP.md) records the remaining evidence. No live signing, funds or credentials are used by the automated checks.

Issue closure is an acceptance decision with these two manual deferrals recorded, not evidence of a live integration or a confirmed reward. The Drips dashboard remains authoritative for current enrollment, points and payout. No points or allocation have been observed or promised by this decision. Verify issue closure and the assigned contributor after merge, then confirm allocation in Drips. Historical appeal records below retain their original dates; they are not the current eligibility verdict.

## Current status (2026-11-30) — appeal 1 pending

- Stellar Wave maintainer application for `Feyo-Protocol/feyo` was **rejected**; user reported receiving the rejection notice about 2026-11-13 (approximate, not independently confirmed).
- Rejection email said an appeal may be submitted after **two weeks** and is unlikely without substantial improvements. The estimated first appeal date is **2026-11-27** if the reported Nov 13 rejection timestamp is correct, but the official Drips dashboard timestamp must establish the actual date.
- Wave 11 is active Nov 18–25, 2026 per the public Stellar program page. Wave 12 has no verified date in this log.
- Open ordinary GitHub issues: #27, #29, #36, #37 and #38 (assigned to @Satwik-Agnihotri). Issues #24, #25, #26 and #28 are closed as completed. Do not mark future issues as Stellar Wave Program issues until approved, and don't promise funding.
- [PR #30](https://github.com/Feyo-Protocol/feyo/pull/30) and [PR #31](https://github.com/Feyo-Protocol/feyo/pull/31) are substantive merged improvements since the reported rejection: reproducible runtime/browser CI, an independent Testnet exact-match verifier, trusted status integration, and the accessible user-facing verification workflow. PR #31 closed Issue #28; merged-main GitHub CI passed.
- [PR #33](https://github.com/Feyo-Protocol/feyo/pull/33) merged on 2026-11-30 as `9248637`: read-only recipient account and exact issued-asset trustline readiness preflight. It closed Issue #25; merged-main CI passed and Vercel reported the production deployment completed. Funded and unfunded native-XLM readiness states were manually checked in production on 2026-11-30.
- [PR #35](https://github.com/Feyo-Protocol/feyo/pull/35) merged on 2026-11-30 as `c5aaf2b`: unsigned native-XLM Testnet payment preview with explicit review (closes #26). Production-checked the same day; Horizon independently confirmed the source account sequence and balance were unchanged, so nothing was signed or submitted. Details in `docs/PROJECT_HANDOFF.md` §3a.
- Rejection notice (generic, no repo-specific reason): repos are assessed on relevance to the Program using criteria including past repo and hackathon activity, code and documentation substance, and maintainer activity in the respective ecosystem. The appeal should address each of these.
- Contributor outreach: on 2026-11-30 the maintainer messaged previous contributors about open issues #24 and #29; new scoped issues #36, #37 and #38 were opened. No Program labels or rewards were promised.
- [PR #40](https://github.com/Feyo-Protocol/feyo/pull/40) from returning outside contributor @Oluwa-Laughter merged on 2026-11-30 (closes #24) after maintainer review; [PR #41](https://github.com/Feyo-Protocol/feyo/pull/41) replaced the illustrative landing dashboard with an accurate depiction of live Testnet features.
- The production `/app` verification workflow was manually checked on 2026-11-22 with an unrelated public Testnet transaction. Exact expected details returned `VERIFIED`, an amount changed from `1.87` to `1.88` returned `PAYMENT MISMATCH`, and a short hash returned `INVALID REQUEST` before any Horizon call. This is deployed read-only verification evidence, not a Feyo-created, funded, signed or broadcast payment.
- These improvements are potential appeal evidence only. They do not establish Drips acceptance, Wave eligibility, funding or permission to use Program labels.

## Appeal 1 — submitted 2026-11-30

- **Initial rejection reason received:** generic notice (relevance to the Program; past repo and hackathon activity; code and documentation substance; maintainer activity in the ecosystem). Reported received ~2026-11-13.
- **Submitted:** 2026-11-30 ~10:26 local time through the official in-app form; Drips showed "Appeal submitted — pending review". 3 appeals were available before submission; a dismissal starts a 1-month cooldown.
- **Improvements cited (merged since rejection):** PRs #30/#31 (verification, closes #22/#23/#28), #33 (recipient readiness, #25), #35 (unsigned XLM preview, #26), #40 (session drafts, #24, outside contributor), #41 (landing page shows only live features), plus docs PRs #32, #34, #39, #42.
- **Verification cited:** merged-main CI; production checks on 2026-11-30 recorded in `docs/PROJECT_HANDOFF.md` §3a.
- **Ecosystem/community evidence cited:** returning outside contributor merge (#40); new contributor assigned to #38; open scoped issues #27, #29, #36, #37. Other maintainers' projects were deliberately not cited.
- **Decision:** pending. Record the outcome and date here when Drips responds. Do not apply Program labels or describe issues as Wave-eligible before approval.
- **Post-submission evidence (not part of the 2026-11-30 appeal text):** [PR #50](https://github.com/Feyo-Protocol/feyo/pull/50) deployed controlled native-XLM Testnet submission; the [0.1 XLM transaction](https://horizon-testnet.stellar.org/transactions/848ce36bcad62fe88cb9f25dd078a1789b43673b4f4c38e5828f034095f55908) matched independent ledger evidence on 2026-12-04. [PR #55](https://github.com/Feyo-Protocol/feyo/pull/55) put direct product and ledger evidence in the README. [PR #56](https://github.com/Feyo-Protocol/feyo/pull/56) added evidence-backed local Testnet receipts; merged-main CI and Vercel deployment passed, and a receipt was observed in production using the already public transaction on 2026-12-05. This records genuine work for later review; it does not change the pending appeal or establish eligibility.

## Cycle record template (copy for every Wave or review)

### Cycle: Stellar Wave __ / YYYY-MM-DD through YYYY-MM-DD

- **Repo eligibility at start:** Approved / Under review / Rejected / Removed; dashboard verification link + timestamp:
- **Rules and point budget version checked:** official URL, date, per-repo/org limits:
- **Selected GitHub issues:** URLs, scope, accepted dependencies and testable acceptance:
- **Enrolled in Drips:** issue URLs, complexity, enrollment date (only if eligible):
- **Contributor assignment:** links, assigned identity (no duplicate identities), date:
- **PRs and reviews:** PR URLs, important review notes, CI outcomes, reviewer:
- **Merged and resolved:** links, merge SHA and Drips resolution evidence:
- **Carry-over/unresolved:** why, owner, next action and whether enrolled issue remains eligible:
- **Security/quality incidents:** redacted summary and follow-up:
- **Product outcome:** actual release, integration evidence, developer/user feedback:
- **Handoff updated:** date/author/commit:

## Appeal record template

- **Initial rejection timestamp and reason received:**
- **Earliest eligibility per dashboard:**
- **Improvements *merged since rejection*:** commit/PR links and what changed:
- **Verification:** test runs, deployed behavior and independently verified transactions, if any:
- **Ecosystem/community evidence:** meaningful external merges, reviews, support and open-source usefulness:
- **Form submitted on/date, URL:**
- **Decision and next eligible action:**

## Rules reminders

Do not describe any issue as eligible or rewarded without official enrollment. Drips generally does not carry Points between Waves even when unresolved issues can roll forward. Maintainers may be required to follow per-org/per-repo budgets, maintain issue assignment and resolve issues under the current rules; organizers retain discretion over repository eligibility. Never fabricate activity or promise payouts.


## 2026-12-21 — #157 contributor-preserving review

The maintainer requested completing original contributor PR #181, retaining Jiggyfavour001's commits and issue assignment, and closing #157 only after review and passing exact-head CI. Corrections fix the clean-WordPress test-file mount and editor wrapper, and obtain actual editor screenshots from GitHub CI. No merge, issue completion, reward amount, finalized payout or live payment is claimed at this entry. The prior #180 allocation evidence above is retained from the closed audit draft #185; that draft is not merged as a replacement for any contributor PR.


## 2026-12-21 — #156 scoped acceptance decision

The maintainer expressly accepted Jiggyfavour001's #156 implementation after code review and passing GitHub CI, with the genuine Testnet-order/public-hash manual check deferred and unperformed. Original PR #182 is the merge target; its incorrect Docker issue #158 closing header is corrected to #156. No contributor reassignment, live payment evidence, reward amount or payout is invented. Observe actual merge/issue closure and the Drips bot before claiming any points.
