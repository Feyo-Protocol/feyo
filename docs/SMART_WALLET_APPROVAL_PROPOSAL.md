# Issue #104 — smart-wallet technical approval proposal (not implemented)

Status: **BLOCKED pending written maintainer approval on issue #104**. This document is a proposal, not an implemented feature.

## Proposed contract and library

- Candidate: OpenZeppelin Stellar smart-account contract integrated through `stellar/smart-account-kit` (version 0.11.1 as inspected December 18, 2026).
- Repository: https://github.com/stellar/smart-account-kit
- License: Apache-2.0. The SDK has ongoing development and tests, but the SDK, demo and relayer integration explicitly state **no independent third-party audit**. The underlying OpenZeppelin contract audit has a different revision/scope and is not an audit of this integration.
- The kit requires `@stellar/stellar-sdk ^17.4.0`; Feyo currently declares `^17.3.0`. Do not add or update dependencies until the maintainer approves a compatible locked version and reviews bundle/runtime changes.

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

## Approval requested

Please approve or reject this contract/library, SDK upgrade, fee payer and deployment approach in issue #104. No corresponding implementation should be labeled complete before this approval and a real verified Testnet deployment.
