# Feyo — architecture decisions and guardrails

Keep this as a small **append-only decision log**. Significant changes to product architecture, trust boundaries, dependencies, data storage, APIs or payment execution need a dated entry recording context, options, decision, consequences, tests and related PR. Decisions do not imply implementations are merged.

## ADR-001 — Non-custodial, explicit user authorization (2026-11-21; standing policy)

**Decision:** Feyo will not request, store or transmit user recovery phrases, signing seeds or private keys. When implemented, transaction signing must be an explicit action in the user's wallet after reviewing destination, exact amount, asset issuer, fee, network and expiration.

**Consequence:** signing never implies submission or settlement; do not add hidden auto-execution. Agent tooling requires a separately reviewed policy and approval boundary.

## ADR-002 — Testnet-only staged rollout (2026-11-21; standing policy)

**Decision:** keep the current Feyo application limited to the canonical Stellar Testnet passphrase. Testnet verification, Classic transaction preview, wallet authorization and future submission are separate milestones; Mainnet and regulated off-ramps require independent threat modeling, review and evidence.

**Consequence:** fail closed on account/network changes, and clearly mark all test assets as valueless.

## ADR-003 — Settlement requires independent exact-match evidence (2026-11-21; accepted in PR #30)

**Context:** a draft, client flag, signature or submission response can be misleading. **Decision:** only a verified successful network transaction and complete matching payment operation (hash, source, recipient, exact integer amount, asset type/code/issuer, network and valid ledger) may appear settled. A Horizon 404 is pending/absent, not definite failure. Check stale-request behavior and refuse copied/serialized verifier flags.

**Scope:** PR #30 added the read-only Testnet verifier and status adapter. The later Issue #28 UI milestone consumes that contract but adds no funded transfer, transaction construction, signing or broadcast. Reverify exact branch, merge and deployment status before making product claims.

## ADR-004 — Persist and reconcile attempts before broadcast (2026-11-21; implemented in PR #50, one live Testnet smoke test)

**Decision:** submission needs durable attempt/intent fingerprint, idempotency scope, signed-envelope identity and tx hash saved before network submission. Issue #49 uses the browser's local storage and a per-account Web Lock to preserve one time-bounded signed attempt before any POST; if either is unavailable, no broadcast occurs. On ambiguous outcomes, check the original hash and retry only the identical signed envelope while valid. Never blindly rebuild a new transaction/sequence before resolution.

**Risk and limits:** duplicate payments and falsely reported outcomes. The signed XDR is a bearer authorization kept in the browser until the user clears a verified, definitively failed or independently expired attempt; local storage is exposed to any script running on the origin and to others using the same browser profile. PR #50 merged and deployed after passing CI. On 2026-12-04, one genuine native-XLM Testnet transfer matched independent ledger evidence after user-approved wallet signing; an earlier signed attempt expired without settlement. Independent security review and broader failure-path evidence remain necessary before Mainnet is considered. An expired attempt is cleared only after the original hash remains 404 across two lookups and the same Horizon reports a ledger closed after the envelope's maxTime. A 404 alone is not definitive failure.

## ADR-005 — Evidence-driven open-source changes (2026-11-21; standing policy)

**Decision:** issue scope, docs and roadmap follow verified product needs, tests and ecosystem feedback. External programs may help attract contributors but must not dictate architecture, create artificial work, or pressure unsafe merges. Preserve meaningful commit attribution and protected-branch checks.

## ADR-006 — Browser verification requests are bounded and context-scoped (2026-11-21; accepted in PR #31)

**Decision:** the read-only `/app` verification interface validates expected hash, source, destination, exact decimal amount, asset code and issuer before Horizon. It calls the existing verifier through a strict 10-second deadline around the complete verification operation. The deadline returns even if an injected client or response body ignores `AbortSignal`, while still aborting the underlying request. User cancellation remains distinct from timeout. Input edits, component unmount, replacement lookups, wallet account changes, disconnects and network/passphrase changes abort and invalidate active responses.

**Consequence:** timeout, cancellation, unavailable and stale states cannot promote a payment to `Verified`; late resolutions and rejections are consumed and ignored. Only same-process opaque evidence from the existing exact-match verifier can render that label. Public hashes and addresses remain privacy-sensitive and are not persisted or logged by the interface.

**Validation:** deterministic unit tests cover preflight, abort-aware and abort-ignoring deadlines, late resolution/rejection and caller cancellation. Playwright exercises the real component lifecycle for input edits, replacement, unmount, wallet account/disconnect/network/passphrase changes, issued assets, cancellation announcements, result focus, all outcome wording and explorer-link boundaries. An opt-in test checks user-supplied genuine public Testnet evidence.

**Status evidence:** PR #31 merged the interface at protected-main SHA `4670b5511140b8397bd6858ef06362652c6e91b7`; merged-main CI passed, and production checks on 2026-11-22 confirmed verified, amount-mismatch and preflight-invalid-hash outcomes using unrelated public Testnet evidence. This status change does not add signing, submission, custody or Mainnet support.

## Decision entry template

### ADR-NNN — Title (YYYY-MM-DD; Proposed/Accepted/Superseded)

- **Context/problem:**
- **Alternatives:**
- **Decision and rationale:**
- **Security/privacy/operational consequences:**
- **Validation and evidence:**
- **Issue/PR links and date:**
- **Supersedes:** (if applicable)


## ADR-007 — Read-only recipient readiness is observational, not a guarantee (2026-11-27; proposed in Issue #25 branch)

**Context:** payment preparation should identify obvious Testnet destination/account and issued-asset trustline conditions without pretending that a preflight guarantees later execution.

**Decision:** use only the canonical Testnet Horizon account endpoint. Validate the destination public key before requesting data. For issued assets, match both code and issuer; expose Horizon authorization flags and reported balance/limit only when present. A same-code/different-issuer trustline is never accepted. Missing visible trustlines must be described carefully because issuer authorization policy can affect what Horizon exposes. Bound the complete request and response-body read, abort on timeout/cancellation, and invalidate stale results after destination or wallet/network context changes.

**Consequences:** readiness is a point-in-time observation, not a reservation or promise of payment acceptance. This feature does not create accounts/trustlines, calculate guaranteed receiving capacity, sign or submit transactions, or add Mainnet support.

**Validation expected before acceptance:** deterministic funded/unfunded, exact issuer, missing trustline, authorization, limit, malformed response, Horizon failure, timeout and cancellation tests; browser tests for invalid input, stale destination changes and accessible result states. Mark this ADR accepted only after the Issue #25 PR is reviewed and merged.

## ADR-008 — Reviewed Testnet wallet signing is authorization only (2026-12-02; proposed in Issue #27 branch)

**Context:** Unsigned envelope XDR carries no network passphrase, and a reviewed preview can expire or become stale before the user approves a wallet prompt.

**Decision:** only an in-process reviewed preview and a separate user click may invoke Freighter signing. Re-decode the exact unsigned XDR, require the connected and active wallet address plus exact Testnet passphrase, and compare a fresh canonical Testnet Horizon source sequence before and after the wallet prompt. Pass the Testnet passphrase and source address explicitly to Freighter. Accept only a returned envelope with the original transaction hash and a valid source signature. Cancellation or changed context discards the result.

**Consequences:** `Signed · Not submitted` is authorization, not settlement. The workspace discards the signed envelope after validation; there is no broadcast, durable signed-XDR storage, explorer link or verified receipt from signing. This milestone supports the connected Ed25519 account signing a classic native-XLM payment; other signer arrangements need separate review. A future submission flow must satisfy ADR-004 before any broadcast. Mark this ADR accepted only after review and merge.

**Validation:** mocked adapter tests for approval, rejection, missing API, account/network/sequence changes, expiry, cancellation and invalid signature; browser fixtures for explicit click and absence of submission. Real extension signing and a funded Testnet transfer remain unobserved.

## ADR-009 — Receipts require opaque, exact Testnet evidence (2026-12-05; accepted in PR #56)

**Context:** a draft, wallet signature, submission response, copied flag or public hash can be made to look like a paid receipt without confirming the intended operation. Even a valid transaction hash exposes linked public addresses.

**Decision:** derive a local receipt only from the in-process opaque result of the independent Testnet payment verifier. Bind a receipt shown beside a saved attempt to that attempt's hash, source, destination, exact stroop amount and asset identity (including issuer when issued). Keep the full local record in the browser session; copy shareable text only after a user click, shorten displayed source and destination addresses, include the full hash for independent rechecking, and warn that the hash still reveals the public ledger record. A copied text receipt does not carry verifier provenance and cannot be reimported as verified state.

**Consequences:** no server receipt store, upload, analytics, off-chain delivery claim or Mainnet implication. A read-only verification can produce a receipt for any matching public Testnet payment; it does not establish that Feyo submitted that payment. Clipboard contents can be edited, so recipients must inspect the ledger hash themselves. No receipt appears for failed, mismatched, pending or forged evidence.

**Validation:** deterministic native and issued-asset evidence tests, malformed/mismatch and forged-object rejection, browser copy and context-clear checks, narrow-screen overflow, and supported CI passed. PR #56 merged at `a99b1fb`; Vercel deployment completed, and the production read-only verifier displayed the receipt for the already public 0.1 XLM Testnet payment on 2026-12-05. The copy control reported success. No new funded payment or independent security review was performed for this receipt milestone.

## ADR-010 — Bind issued-asset execution to exact issuer and fresh trustline evidence (2026-12-05; proposed in Issue #58)

**Context:** two issued assets can share a code while different issuers control them. A source can lose authorization or asset balance, and a destination can lose capacity, between preview and submission. The native-XLM saved-attempt format is already in users' browsers.

**Decision:** support ordinary non-issuer account payments on Testnet only. Require exact code and issuer in the unsigned XDR, human review, signed attempt, v2 attempt fingerprint, verifier expectation and receipt matching. Check authorized exact trustlines, available source asset after selling liabilities, destination capacity after buying liabilities, and source XLM for the fee at preview and immediately before broadcast. Refuse memo-required destinations and issuer-as-source/destination cases. Continue reading legacy v1 native-XLM attempts and never silently discard them. Preserve the same explicit wallet signing, browser storage, exact-hash recovery and identical-envelope retry boundaries.

**Consequences:** preflight checks remain point-in-time observations, not a guaranteed ledger outcome. Source XLM reserves and changing ledger state may still cause a failure. No asset code is assumed to be official USDC; asset issuance, trustline creation, Mainnet and a public API remain outside this issue. A real-wallet Testnet transfer and independent security review are required before stronger claims.

**Validation gate:** deterministic positive and negative fixtures, signed-attempt tamper tests, legacy storage compatibility, browser review/accessibility checks, CI and a separate user-controlled live Testnet smoke test. Mark accepted only after review and merge; record the actual deployment and live evidence separately.

## ADR-011 — Unauthenticated reusable Testnet XLM requests (2026-12-11; proposed in Issue #60)

**Problem:** merchants/testers currently need to ask payers to retype a recipient and exact amount. **Decision:** a separate `/app/requests` route creates a versioned, bounded URL-fragment request containing only recipient, amount, Testnet and native XLM identity. Strict parsing rejects duplicate/unknown fields and unsupported network/asset/version. No wallet connection, signing, draft or broadcast is triggered by loading the link. The payer must explicitly copy the reviewed request into an editable form and continue through existing payment controls. Fragment changes remount the workspace and discard session drafts/review state; saved attempts retain their existing account-scoped recovery rules.

**Limits:** links are unauthenticated, editable and reusable; they do not prove merchant identity or unique invoice payment. No status, identity label, signed XDR, memo, customer information or secret is accepted. Fragments avoid HTTP request payloads but are visible to browser history and origin scripts. No backend, Mainnet, API or issued-asset request is added. Validation includes hostile/ambiguous parsing, exact decimal round-trip, explicit import, fragment replacement, no automatic signing/submission and mobile layout. A real wallet smoke check and merge/deployment are separately recorded.


## ADR-012 — Exact issued-asset requests and reusable read-only verification (2026-12-18; proposed in PR #88)

Version 2 request fragments carry an exact code and issuer; version 1 XLM links remain compatible. Wallet changes recheck the held asset and never substitute another issuer or native XLM. Requests remain unauthenticated and reusable. This extends ADR-011's native-only request format without adding invoices, Mainnet or trustline creation.

Incoming payments use descending Horizon cursors, exact integer amount/issuer matching and component-local state. Rows and matches are not receipts; Open in Verify only prefills the existing verifier. Bound the complete incoming lookup, including body reading, to 10 seconds and allow cancellation. SEP-1 checks are optional information, not asset approval; only validated HTTPS domains, bounded files and neutral text are used.

The unpublished verifier package re-exports the app's existing source, compiling only its shared read-only modules and types. Opaque evidence remains local to one installed module instance; copied/JSON/other-copy evidence is not trusted. A verified result identifies a matching operation, not a unique matching payment or invoice. Packaging changes neither the app's build nor its deployment configuration. Validation includes fixture parsing, stale-context and cancellation/deadline tests, browser flows, packed-file isolation and outside-repository runtime/type checks. Record actual CI, merge, deployment and live evidence separately in the handoff.


## ADR-013 — Optional Testnet RPC comparison and browser safeguards (2026-12-18, proposed in #83–#86)

Horizon remains the only source of verified evidence and receipts. After verification the user can disclose the public transaction hash to the fixed Stellar Testnet RPC endpoint for a second read. The two APIs may share an operator. Never promote RPC alone to verification. A disagreement takes priority in the result heading and names the conflicting fields. Missing history (including a ledger before oldestLedger), failed reads and malformed data cannot overturn Horizon. Editing or changing wallet context invalidates pending work.

Decode the outer envelope for the Testnet hash, then compare the effective operation source, destination, integer amount and exact asset on one classic payment. Check transaction and operation results, including the inner result hash on successful fee bumps. The offline fixtures under tests/fixtures retain selected public getTransaction fields from 2026-12-18. Signatures were stripped from successful envelopes. For the failure case only result XDR was retained to avoid publishing memo data. Malformed cases mutate these records. No tests depend on public servers.

The browser policy in SECURITY.md permits these two Testnet APIs. Local labels are untrusted notes and never enter a transaction. Signer eligibility is recalculated from fresh account reads so a saved envelope can be retained without broadcasting after a threshold change. These checks cannot prevent changes after the last read.

The PR #87/#88 integration shares an explicit metadata-origin list between CSP and the optional SEP-1 checker. Initially only the public Stellar Testnet reference anchor (`https://testanchor.stellar.org`) is enabled. Other domains are reported as unavailable before fetching; this is not an asset verdict. Adding a metadata origin requires code review and production policy/browser tests. This preserves a narrow connection policy rather than allowing arbitrary HTTPS destinations from pages that can access browser-local signed attempts.


## ADR-014 — Keep Testnet authorization separate from read-only checks (2026-12-18, proposed in #79–82)

A wallet choice must preserve the same signing checks. Freighter and the experimental injected Scopuly provider share one Testnet adapter contract. Selecting another wallet remounts the session even if both expose the same account. Missing account or network evidence blocks signing. Neither wallet adapter submits payments.

A receipt fragment is an untrusted claim. A fresh verifier result is required before showing evidence. Both account addresses remain visible in browser history and to anyone receiving the link. The local MCP process imports the existing read-only modules and restricts requests to Testnet Horizon. Its SDK stays outside the application.

Only the opt-in payment harness provisions ephemeral Testnet signers. It reports public hashes and outcomes. Automated ledger checks cannot establish extension compatibility or replace independent review.

## ADR-015 — Read-only inspection, account reports and isolated claims (2026-12-18; contributor proposal)

The XDR inspector decodes locally without storage, signing, simulation or network requests. The selected passphrase is only a hash input. Classic risk notes are advisory; Soroban invocations are not explained.

A claim is a separate, one-operation reviewed Testnet envelope, never a payment intent or receipt. The claim signer checks the active wallet and exact signed hash and signature. The claim record is persisted before a deliberate POST; the same per-account Web Lock and separate attempt keys prevent a saved claim and payment from being broadcast concurrently in Feyo. Ambiguous outcomes remain saved until independent exact-envelope ledger evidence or a sufficiently late ledger with repeated 404s establishes expiry. #77 must use these same coordination safeguards if merged; no trustline flow is added by this change.

Reports roll forward from account creation and roll backward from a ledger-anchored snapshot, use exact integer stroops and treat unknown types or missing history as unreconciled. The #106 follow-up reads exact successful transaction metadata for revocation operations, attributes removed pool-share trustlines to the affected trustor and does not debit the issuer. Transaction hash, ledger/cursor identity, operation index and before-removal balance must match; absent or inconsistent metadata remains visibly unknown. Recorded public Testnet histories reconcile against independently captured account balances, while generated fixtures cover malformed evidence and multiple pools. No external dependency, real wallet transaction or Mainnet functionality is added by this reporting change. The maintainer approved the scoped #104 draft on 2026-12-19; implementation review and separately reviewed live deployment remain required.

## Local encrypted export and restore (issue #100, contributor branch)

Use the browser Web Crypto API with PBKDF2-SHA256 (600,000 iterations), a random 128-bit salt, AES-256-GCM and a fresh 96-bit nonce. The authenticated versioned file includes only recognized persistent Testnet records (recipient list, payment attempt and claim attempt); session drafts remain ephemeral. File contents and passwords never go to a server. Restore decrypts before preview, reuses the existing record validators, skips invalid records and requires explicit confirmation. Existing unresolved records remain untouched, even if the user imports a different attempt. Recheck local state while holding the same source-account locks used by submission; refuse conflicting claim/payment imports. A storage failure attempts rollback; browser storage is not a transactional database and catastrophic storage failure requires manual recovery.

## In-progress signature collection, contract previews and RPC reads (issues #97–99)

The standalone cosigning helper verifies current Ed25519 signer weight on the exact Testnet hash and canonicalizes signatures; it does not yet provide wallet coordination or durable broadcast. The SAC helper derives the contract ID, constructs transfer parameters and applies only matching source-account authorization and bounded simulation fees; it is not connected to signing, persistent attempts or network verification. RPC reads accept explicit account/trustline ledger keys and normalize exact amounts; getLedgerEntries cannot enumerate unknown trustlines, so the balance fallback is explicitly native-only rather than misrepresenting an incomplete portfolio. Recipient and unsigned preview reads can fall back to exact account/trustline keys, the destination memo data key, and RPC inclusion-fee estimates after network failures or HTTP 5xx. Full portfolio enumeration and non-Ed25519 RPC signer types remain outside supported scope. See ADR-021 for the #99 follow-up. Existing classic-payment signing, submission and verification rules remain unchanged.


## ADR-016 — Bounded checkout reads and coordinated batch attempts (2026-12-19; PR #109)

The unpublished checkout package reuses request and incoming-payment modules. A possible match is not an invoice or settled order. An independent wall-clock timer, cancellation and pagehide bound watching; HTTP 429 backs off. A scan is capped at 1000 records and reports incomplete history. No wallet, signing or broadcast is exposed.

A batch is one bounded Testnet classic-payment transaction with at most 100 exact rows. Decode and compare every operation and display string before opaque in-session review. Preserve the full muxed destination and integer ID; account readiness reads use its base G-address. Memo-required recipients fail closed because batch memos are unsupported. Aggregate spend checks deduct native reserve and selling liabilities, and combine issued-asset payouts per exact issuer and recipient trustline.

Version-4 batch records retain the exact signed envelope, hash, source, attempt identity and decoded review. Keep v1–v3 readers. Batch, ordinary payment, path, claim and restore operations share the same per-account Web Lock and recognize all four persistent keys, including invalid unresolved records. Signing saves; a separate click submits. Reconciliation only reads the original hash. Explicit identical-envelope retry checks current wallet, source sequence/signers, fee, balances, reserve and recipient readiness; a rebuilt readiness envelope is never signed or sent. Persist broadcast intent before POST. Complete-operation deadlines cover fetch and body reads even if abort is ignored. Ambiguous results remain saved.

Batch evidence requires matching hash/source and a distinct successful operation ID for every exact destination, asset and stroop amount. Caller flags, copied outcomes and mismatches cannot clear attempts. Clearing requires the module's current resolution bound to source, attempt identity and hash; expiry requires finite later-ledger evidence plus repeated hash absence. Context and other-tab changes discard stale UI work. Browser-local coordination cannot control another application or changes after the final network read. Fixture coverage is separate from real extension compatibility, funded transfers and independent security review; no new live evidence or Mainnet support is claimed.

## ADR-017 — Local agent proposals remain untrusted human-review links (2026-12-18; proposed in #94)

**Context:** Agents may prepare a Testnet payment request but must never receive
wallet signing or submission capabilities. **Decision:** The standalone local
MCP process enables proposals only with a strict operator-supplied on-disk
policy (recipient allowlist and exact per-asset maximum); any proposal is
audited before returning a link, with no secrets or agent notes in the log.
The links reuse existing unauthenticated request formats, with a visible
agent-origin cue, and remain non-authoritative. No change to wallet signing
boundaries. **Validation:** SDK-client MCP tests cover acceptance, policy
failure, malformed fields and secrets. Real wallet execution is outside scope.
**Status:** Contribution branch, not merged or deployed.


## ADR-018 — Offline QR encoding and deliberate camera access (2026-12-18; proposed in #95)

**Decision:** Encode Testnet request and receipt links locally as SVG QR
codes without contacting third-party servers or adding dependencies.
Camera scanning is click-triggered, same-origin and guarded by the existing
strict request/receipt parsers. Relax the browser Permissions Policy only
from `camera=()` to `camera=(self)`; CSP stays unchanged. Never keep
frames, and stop camera tracks on all exits. **Risk:** QR links disclose
public account details to anyone who scans them; a receipt URL is a claim,
not proof. **Status:** unmerged contribution, pending browser testing and
manual real-phone scan evidence.


## ADR-019 — SEP-10 challenge signatures are not payment signatures (2026-12-18; proposed #93)

**Context:** Test anchor authentication signs a server-originated challenge,
which is untrusted input. **Decision:** Only the fixed
`https://testanchor.stellar.org` domain is allowed. The dedicated SEP-10
boundary requires the official SDK's server signature, network, sequence and
manageData checks, plus explicit source/account/time bound validation.
Only after all checks may the connected wallet sign a challenge. The
payment signing module continues to refuse all non-payment transactions.
Token exchange returns an ephemeral credential held only in component memory;
it is dropped on account change, disconnect and unmount. SEP-24 `/info` is
a separate read-only operation; never initiate deposits or withdrawals.
**Status:** unmerged contribution. Mocked tests and a real wallet smoke test
are separate gates.


## ADR-020 — Strict-receive paths use a separate saved v3 payment lifecycle (2026-12-18; proposed #92)

**Context:** Route quotes change in seconds, and a strict-receive payment
must guarantee the destination receives exactly its requested asset amount
while debiting no more than a capped source maximum. **Decision:** Path
search uses canonical Testnet Horizon and exact issuer identities. The
unsigned builder validates 30-second quote freshness, exact stroop
amounts, source balance, destination trustline, time bounds, signer
threshold and fee limits. Its decoder verifies every signed field.
A dedicated wallet method signs only reviewed, strict-receive XDR and
never submits. Storage version 3 and the pre-existing per-source Web Lock
coordinate with version 1/2/3 classic payments, version 4 batches and saved claims; never replace or
erase an unresolved envelope. Reconciliation requires exact-hash successful
path operation evidence; insufficient or unavailable data stays pending.
An expiry needs another closed ledger and second hash lookup. **Status:**
not merged/deployed; security review and exact-head test suite are required.


### 2026-12-19 — PR #107 maintainer validation of ADR-017–020

- ADR-017: a TypeScript import-graph regression follows the MCP entry point and owned imports, refusing wallet, transaction-building/signing and attempt modules. Official MCP client fixtures exercise proposal policy and audit behavior.
- ADR-018: correct the QR version/error-correction table. Known-answer matrices for all 20 supported versions and representative native/issued/receipt/UTF-8 lengths were independently decoded with jsQR 1.4.0 and compared module-for-module to node-qrcode 1.5.4. Optional reference tooling is outside application dependencies; see `tests/fixtures/qr/README.md`. Camera cleanup covers pending permission, startup/detection failures, cancellation, scan, page hiding and unmount; late streams are stopped.
- ADR-019: metadata/info reads require an explicit click. Complete-operation deadlines and streamed response caps cover abort-ignoring transports. Strict SEP-24 enabled flags, exact coherent limits and fees are required. Challenge signature checks remain separate from payment signing; tokens stay only in component memory and are cleared when context changes or work stops.
- ADR-020: preview and pre-broadcast reuse fresh source/destination, signer, sequence, fee, reserve, liability and trustline-capacity checks. Repeated exact-hash absence needs a finite later closed-ledger time and valid ledger identity before expiry. Clearing requires a current-attempt capability under the same account lock; copied outcome flags cannot clear records. A dedicated receipt accepts only freshly retrieved, matching path evidence, including the actual debit, exact receive, path, operation and ledger identity.

**Status:** maintained contribution pending final-head CI and merge. The maintainer explicitly deferred the real test-anchor sign-in and real-phone scan; these remain unperformed and must not be presented as passed. Follow [PR107_MANUAL_FOLLOWUP.md](PR107_MANUAL_FOLLOWUP.md) before making live compatibility claims. No live wallet, funded transfer or Mainnet validation is implied.

## ADR-022 — Shared-account and SAC payment execution follow-up (#97–98)

The follow-up reuses the existing helpers and introduces a separate explicit review panel, not a new wallet or custody service. Shared-account packages carry an unsigned Testnet envelope and a convenience summary; the recipient's review decodes the envelope and ignores the transmitted summary. The supported policy is current Ed25519 signer weights at the medium threshold, with 15-minute, one-hour or 24-hour bounded validity, selected before authorization. Each wallet signs the identical hash, never another signer's secret. Canonical signature order is public-key order. Copied signed XDR is bearer authorization; share privately and never send it to a Feyo server.

Contract destinations are supported only in Testnet drafts, separate from classic G/M transfers. Only exact native or classic issued assets with derived Testnet SAC IDs can be sent; no arbitrary token contract IDs, contract sources, or additional authorization are supported. Simulation is bounded, applies source-only invocation authorization and caps resource fees at 1,000,000 stroops; the final decoded envelope supplies the reviewed fee breakdown and exact transfer details. RPC verification checks the original hash, envelope, successful operation result and exactly one matching SAC transfer event (V3 Soroban or V4 operation metadata; plain i128 amount for a non-muxed contract recipient). An optional fourth topic must match the exact asset string. Unknown or unsupported evidence cannot settle the attempt.

Version 5 saved attempts use the existing per-source exclusive lock and the cross-kind interlock, including backup validation; old attempt versions remain unchanged. Signing, saving and broadcast are distinct. Broadcast refreshes source sequence, current signers and weights, checks classic memo/trustline rules, persists before the network request and rechecks the original hash independently. An uncertain or mismatched receipt retains the record; an RPC missing hash is only expired if retention covers the whole validity window and a later ledger closes beyond expiry. No production deployment or live transfer is implied by fixtures.

## ADR-021 — Bounded Testnet read fallback and provider observations (#99 follow-up, proposed 2026-12-19)

Horizon remains the first choice. Each read reserves half of its deadline for Horizon and half for the canonical Stellar Testnet RPC fallback. Network or body transport failure, timeout, and HTTP 5xx permit fallback; a Horizon 404 is a confirmed missing account, and other 4xx or malformed successful JSON never trigger fallback. Cancellation stops both paths. RPC must return matching requested keys, valid XDR, ledger metadata, and supported account/trustline fields; corrupt or unsupported entries never produce a usable result.

RPC can read native balances and explicit classic trustlines, Ed25519 signer keys/weights, thresholds, sequence, account and trustline flags, liabilities and account sponsorship counts. It cannot enumerate the unknown trustlines of a portfolio; the wallet shows native-only explicitly, and recipient/preview read only the selected asset and necessary account/memo keys. RPC fee statistics are recent inclusion-bid estimates subject to the existing protocol minimum and preview cap. Each observed source, destination and fee provider and ledger is displayed separately; missing provider ledger information is labeled not reported. Different observed ledgers are not an atomic cross-provider snapshot. No change to signing, controlled submission, or independently verified settlement; these still require the original Horizon checks.

Recorded public response pairs and capture metadata are in [the fixture directory](../tests/fixtures/rpc-read/README.md). Tests replay data and failures without signing or sending payments. A future indexed portfolio provider or additional signer types requires separate review.


### 2026-12-19 maintainer integration of ADR-021/022

Keep separate provider observations while allowing the dedicated shared-account preview to defer threshold collection to its strict cosigning boundary. Complete-operation deadlines and abortable account locks make cancelled shared/contract work releasable; input snapshots, validated stored-kind dispatch and late-result checks preserve the reviewed envelope and original saved attempt. Explicit stop/storage-change handling must never turn a timeout into replacement authorization. The actual Feyo live-wallet SAC smoke remains deferred and unperformed; external protocol evidence is not claimed as that application smoke. No new signing/funding flow was executed by the review.

## ADR-023 — Testnet passkey smart-wallet draft (#104)

Use the pinned OpenZeppelin WebAuthn signer constructor with the connected classic Testnet account as deployer and fee payer, rather than a raw secret or shared-deployer relayer. See [the reviewed decision and transaction shape](SMART_WALLET_APPROVAL_PROPOSAL.md). Recovery, spending, Mainnet and third-party fee sponsorship are excluded. Recorded fixture success is not a real deployment.


## ADR-024 — Trustline changes use a separate reviewed signing boundary (2026-12-21; proposed in #77)

**Context:** a `changeTrust` operation consumes the same account sequence as a payment but is not a payment. Reusing the payment signer would blur the authorization boundary and could let a crafted preview authorize the wrong operation type. A new trustline also raises the minimum XLM reserve, and removal must refuse a non-empty line.

**Decision:** `src/lib/stellar/trustline.ts` builds one unsigned Testnet `changeTrust` from an exact code, full issuer and limit, then decodes and compares every field before review. `signReviewedTrustline` in the same module accepts only an in-session review created by `confirmTrustlineReview`; the payment signer refuses those reviews and the trustline signer refuses payment reviews. Signing requires explicit approval, active Testnet account/passphrase, current sequence before and after the wallet prompt, bounded expiry, identical hash and a valid source signature. Signing never submits. The signed envelope is persisted under the same per-source Web Lock and a new version-1 trustline key that participates in the existing cross-kind interlock, so a saved payment, claim, batch or path attempt blocks a trustline change and vice versa.

Broadcast requires a separate click, re-reads account/sequence/reserve and current trustline state, persists the broadcast intent before one POST, and never rebuilds after an ambiguous response. Verification requires exact-hash successful `changeTrust` evidence plus a fresh account read confirming the expected trustline state. A 400 `extras.result_codes` value is diagnostic only and never changes the outcome. No asset is called safe or official; issuer authorization, pool shares, swaps, issuing and Mainnet remain out of scope.

**Consequences:** two distinct authorization types now exist; neither can stand in for the other. Old payment attempt records remain readable. Fixture coverage is not a real wallet or funded Testnet result.

**Validation expected before acceptance:** deterministic build/decode/refusal tests, a test that the payment signer refuses a trustline review, cross-attempt interlock, changed-state and rejection/uncertain-outcome browser flows, then exact-head CI and maintainer review.

**Issue/PR links:** #77, draft PR #183.

### Freighter request correlation during passkey integration review (2026-12-19)

The pinned bridge uses numeric timestamp/random request IDs. A fixture probe reproduced cross-type replies when concurrent starts reused an ID. The provider spaces request starts, keeps response promises independent so pending signing cannot block account/network checks, and rejects a stalled/backward clock. Exact hash/signature/network and independent ledger checks remain unchanged. Deterministic installed-bridge tests and a 1,000-read browser probe cover the correction. No wallet permission or dependency change and no live signing/transfer were performed.

### 2026-12-22 — PR #183 review of federation connections and ledger-shaped evidence

Only the two workspace entry routes (`/app`, `/app/requests`) permit arbitrary HTTPS connections for explicit SEP-2 lookups. All other pages keep their existing connection allowlist. Script nonces, frame/form restrictions and wallet boundaries stay in place. The resolver refuses redirects, credentials and URL fragments, uses no referrer or cache, sends the complete Stellar address and checks the echoed identity. A name resolves only after a deliberate click and enters a draft only after full-account acceptance; untrusted domain text never authorizes signing.

Horizon reserves are exact uint32 integer stroops; account reserve arithmetic includes subentries, sponsorship and native selling liabilities. Trustline removal examines liabilities on the exact balance line. Verification uses `change_trust` JSON, exact source/code/issuer/limit, a successful hash and a fresh matching account. A local clock alone cannot establish expiry, and copied result flags cannot clear an attempt. Account-creation receipts remain distinct; the classic-payment-only v1 public link format is refused for them. New deterministic unit/browser coverage and fresh exact-head CI are required; no live-wallet or deployment claim is made.

### 2026-12-22 — PR #186 memo/reserve/history integration with account creation

Classic text/ID memos bind the draft, decoded envelope, v4 saved attempt, exact ledger expectation and evidence-backed receipt. Legacy v1-v3 and explicit account-creation v6 fingerprints remain unchanged. Creation with a memo and memo-bearing contract drafts are refused explicitly; no path silently drops public memo data. Classic receipt links carry memo constraints in v2 and remain unavailable for account creation.

Spendable checks use exact integer stroops and the latest Testnet reserve. History contains validated public facts only, with operation type retained for account creation; it stores neither XDR nor signatures nor memo text. Archive-before-clear requires an in-process resolved-outcome capability for the same current signed envelope under its account lock. Serialized labels are never settlement proof or authorization to replace an unresolved attempt. A history receipt still requires fresh exact-hash verification. CI is advisory by explicit maintainer policy; no live-wallet, Mainnet or deployment evidence is asserted.

## ADR-025 — Offline practice and read-only verifier packages keep trust boundaries explicit (2026-12-22; in PR #212)

**Context:** workshops need an onboarding path without a wallet, connectivity or test funds; PHP and Go services need local exact-payment verification; and webhook consumers need multi-account polling without one failing message blocking every account.

**Decision:** keep `/learn/practice` isolated from wallet, Stellar-network and storage APIs, with fake data and explicitly simulated lifecycle outcomes. Go and PHP verifiers use fixed Stellar Testnet Horizon reads, exact stroop amounts and operation-level matching; they never sign or submit. The webhook watcher keeps per-account cursors and failed-message queues in one atomically replaced state file, applies one shared Horizon rate limiter, advances after successful delivery or durable queueing, and exposes manual replay. Delivery is at-least-once: receivers must deduplicate the stable operation ID.

**Consequences:** practice results are never evidence of a real payment. Verifier `not_found` or `unavailable` outcomes remain distinct from confirmed failure and only independently matched operation evidence is `verified`. Failed webhook replay may duplicate a previously accepted message, so integrations must remain idempotent. Persisted state is local and should be protected as operational data.

**Validation:** Go race tests/vet, watcher state/replay/multi-account tests, and the offline phone-width browser test passed locally. The PHP 8.2/8.3 fixture/syntax workflow is configured but local PHP is unavailable; exact-head CI results remain pending. The full Node suite has five failures in untouched create-account/RPC recorded tests, and the page-weight check reports the homepage above its existing limit. Details are in [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md). PR #212 remains unmerged and undeployed.

**Issue/PR links:** #194, #195, #202, #205; PR #212.

## ADR-026 — Read-only MCP inspection returns bounded, marked ledger data (2026-12-22; proposed in #159)

**Context:** assistants need transaction explanations and account activity, but XDR and Horizon fields may contain user-controlled text, including instructions or secret-key-shaped values.

**Decision:** add local, read-only Testnet MCP tools that reuse the transaction inspector and Horizon activity reader. Strict input and output schemas describe the data contract. Never expose transaction signatures; bound ledger text, mark it as untrusted, redact secret-key-shaped values, and retain unknown activity operations as explicitly unexplained rows. Do not add signing, submission, Mainnet, hosting or dependencies.

**Consequences:** XDR inspection is local; account lookups disclose a public address to Testnet Horizon. MCP consumers must treat marked values as data rather than instructions. The tools do not establish payment settlement or provide authorization.

**Validation:** the official MCP SDK client tests signed-XDR omission, raw and embedded secret refusal/redaction, hostile ledger text, bounded output, paging, unknown operations, strict schemas and the read-only import boundary. Node 22.23.3 package tests pass 6/6; see [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md) for all local checks and unrelated root-suite failures. No live network, wallet or payment actions were used.

**Issue/PR links:** #159; PR #217; competing proposal #168.
