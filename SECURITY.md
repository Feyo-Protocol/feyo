# Security policy

## Reporting a vulnerability

Please do not report security vulnerabilities in public issues. Use GitHub's private vulnerability reporting for this repository when available. If it is not available, contact the maintainers privately through the repository's verified GitHub contact channel and include the affected component, impact, reproduction steps, and a safe contact method.

Do not include real private keys, credentials, or user data in a report.

## Scope

This project is early-stage. Reports involving payment authorization, key handling, transaction verification, provider integrations, dependency vulnerabilities, or documentation that could cause unsafe use are welcome.

Feyo's current code supports user-approved native-XLM and exact issued-asset transfers on Stellar Testnet. Only native XLM has a recorded real-wallet transfer; issued assets have fixture coverage but no live-wallet payment evidence yet. It does not support Mainnet payments or Nigerian bank payouts. Testnet assets have no monetary value; an independent security review remains outstanding.
