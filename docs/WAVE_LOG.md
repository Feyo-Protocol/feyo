# Feyo — Drips eligibility and Wave operations log

**Purpose:** maintain factual, date-scoped records without changing Feyo's independent product roadmap. Source of truth for actual eligibility is the Drips maintainer dashboard, not this log. Refer to [MAINTAINER_PLAYBOOK.md](MAINTAINER_PLAYBOOK.md) and official rules before acting.

## Current status (2026-11-30)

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
