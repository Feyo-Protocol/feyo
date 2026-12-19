# Issue #104 — smart-wallet technical approval and implementation decision

Status: **Testnet development approved** by [maintainer comment](https://github.com/Feyo-Protocol/feyo/issues/104#issuecomment-7864299140). The recorded approval covers scoped development, dependency pins and the connected-wallet fee-payer approach. A separate concrete live deployment approval has not been independently verified; genuine live creation and receiving evidence remain outstanding. Do not treat fixture verification as live evidence.

## Proposed contract and library

- Candidate: OpenZeppelin Stellar smart-account contract integrated through `stellar/smart-account-kit` (version 0.11.1 as inspected December 18, 2026).
- Repository: https://github.com/stellar/smart-account-kit
- License: Apache-2.0. The SDK has ongoing development and tests, but the SDK, demo and relayer integration explicitly state **no independent third-party audit**. The underlying OpenZeppelin contract audit has a different revision/scope and is not an audit of this integration.
- The kit requires `@stellar/stellar-sdk ^17.4.0`; Feyo currently declares `^17.3.0`. The follow-up pins `smart-account-kit@0.11.1` and `@stellar/stellar-sdk@17.4.0`; transitive versions are locked. The built-in kit creation method needs a raw deployer key or relayer, so Feyo uses only its public signer and ScVal helpers, with no kit-managed deployer or hosted indexer.

## How to derive and deploy the account

1. Use WebAuthn on the client to register a passkey with an authenticator. The passkey private material stays on the device/password manager.
2. Derive the prospective `C...` smart-wallet address using the approved library and the pinned/verified contract WASM hash on **Testnet only**.
3. Proposed fee payer: the user's *already connected G-account* through Freighter/Scopuly. Present the complete deployment payload, fee and address for separate review and signature. A gas-sponsoring relayer is **not** part of this proposal; if one is requested, it requires a separate security/operations review and explicitly named service.
4. Submit only following an explicit separate confirmation. Verify the resulting transaction, deployed code identity and smart-account authorization on chain before calling the wallet created.
5. Persist only public `C...` wallet address and nonsecret credential metadata in browser storage; no secret seed, credential private key or recovery phrase.

## Receiving XLM

Read the smart account balance from the Stellar Asset Contract. Payment *to* `C...` from an existing classic wallet must be a separately reviewed supported contract transfer, not a classic payment operation pretending the destination is a G-account. Coordinate with issue #98. Do not permit sending *from* the smart wallet in this issue.

## Failure modes and recovery decision

- User cancels WebAuthn: no wallet is created or marked funded.
- Browser lacks WebAuthn or authenticator: clear unsupported error.
- Deployment fails or is ambiguous: show pending/unknown until exact Testnet RPC evidence resolves it. Never silently rebuild and resubmit with another sequence.
- Losing every registered passkey can make assets permanently inaccessible. Recovery/multiple passkeys are explicitly **out of scope**; explain this before setup.
- Tests: deterministic SDK fixtures and WebAuthn virtual authenticator, wrong-network, cancelled prompt, malformed addresses, XLM SAC balance parsing, and one genuine Testnet deployment with a public transaction hash. No Mainnet.

## Approval boundary

Scoped Testnet draft development is approved in the linked maintainer comment. Before a funded live test, submit the generated unsigned deployment, exact public payer/address and fee limits for the separately required review. No genuine new wallet or receiving payment is inferred from fixture results or existing uploaded code. The original live acceptance criteria remain open.

## Implementation and reviewed transaction shape (2026-12-19)

- OpenZeppelin stellar-accounts v0.8.0, commit `ddc327eb92d63709436da3a8455f641c2d5476c5`, account WASM `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`.
- Testnet WebAuthn verifier `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`, verifier WASM `e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76`. No Ed25519 verifier or policies are installed. Provenance: [upstream deployment manifest](https://github.com/stellar/smart-account-kit/blob/main/docs/deployments-stellar-accounts-0.8-2026-10-25.md).
- Browser WebAuthn ES256 discoverable, user-verified credential; validate challenge, RP hash and origin, export only uncompressed public key and credential ID. No attestation identifiers or private credential material stored. CreateContractV2 with source G-account as deployer, SHA256(credential ID) salt, exactly one External(WebAuthn verifier, public key + ID) signer and empty policy map. The contract address is the Testnet contract-ID preimage hash; it is **prospective** until independent successful hash and instance verification.
- Fixed 100-stroop base fee, at most 1,000,000 resource-fee stroops, 300-second time bound. Simulation must return the derived address, one exact source-account authorization with no children, consistent resource fee and unmodified transaction. Review public payer, address, WASM, verifier, fee, hash. Fresh extension account/network and sequence checked before signature and separate broadcast; wallet signature must bind exact envelope.
- Cross-tab attempt lock shared with payments, claims, batches and paths; persist original hash before RPC broadcast, never store or expose signed deployment XDR. Read exact hash and compare constructor plus pinned wallet/verifier instance code before marking created; no automatic retry or replacement when ambiguous. Pending attempts remain blocked if independent evidence is unavailable. The public registration metadata and confirmed hash restore across reload; the balance is freshly read via XLM SAC.
- Receiving uses the confirmed public C-address, coordinated with [#98 follow-up PR #140](https://github.com/Feyo-Protocol/feyo/pull/140), now merged. Its application live-wallet smoke remains deferred and unperformed. Do not treat the copyable address or browser fixture as live payment settlement. No smart-wallet spending, recovery, Mainnet or third-party fee payer.
- Virtual-authenticator browser tests exercise the complete fixture lifecycle, cancelled/unsupported/failed prompt, not-found deployment and reload. Real wallet signing/deployment and actual payment reception must be documented separately using independently retrieved public evidence; no signed XDR, keys or credential IDs in PR screenshots.

## Maintainer review safeguards (2026-12-19)

Complete-operation cancellation bounds WebAuthn, wallet signing and queued locks. Public metadata changes invalidate approval; all six account-attempt kinds are rechecked before durable intent and broadcast. Saved deployment identity binds the exact constructor and credential metadata. Independent creation requires the original hash, a successful operation result and unique exact WASM instances at a sufficiently recent ledger. Read-only recovery uses the durable attempt hash even if the separate convenience-cache write failed.

Public deployment attempt records participate in encrypted transaction backup validation and interlocks. These backups do not contain the passkey or registration metadata. The deployment flow retains failed/unknown records conservatively: it offers no new-sequence retry or automatic failed/expired-attempt clearing. The original hash must be checked independently; broader resolution UX is a remaining limitation, not permission to delete unresolved records.

The Node test compiler preserves native dynamic imports with NodeNext, and the public signer ScVal crosses the SDK package boundary by canonical XDR serialization. This exercises the actual ESM-only kit helper without mixing ESM/CommonJS XDR wrapper identities. Package pins and constructor policy remain unchanged.
