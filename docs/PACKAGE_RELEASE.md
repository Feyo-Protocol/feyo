# Preparing package files

This makes installable files of `@feyo/testnet-payment-verifier` and `@feyo/testnet-checkout-kit` for review. It does **not** publish to npm, create a GitHub release or choose a public version number. Those need a separate maintainer decision.

## Before you start

1. If the version in a package's `package.json` changes, add a matching `## <version>` section to its `CHANGELOG.md`.
2. If an export or its comment changes, run `npm run docs:api:generate` and then `npm run docs:search:generate`, and commit the result.

## Run the workflow

1. On GitHub, open **Actions → Package release files → Run workflow** and choose the branch. The workflow must already exist on the default branch of that repository or fork.
2. When it passes, download the `feyo-packages-<commit>` artifact from the run page. It is kept for 14 days.

The run has read-only access and uses no secrets. It stops if a test fails, a package holds an unexpected file, a changelog entry is missing or the API reference is out of date.

## Check and install the files

```bash
unzip feyo-packages-<commit>.zip -d feyo-packages && cd feyo-packages
sha256sum --check SHA256SUMS
npm install @stellar/stellar-sdk@^17.3.0 ./feyo-testnet-payment-verifier-<version>.tgz
```

A matching checksum shows that the file is the one the run produced. It does not show who started the run or that the code was reviewed, so also check the commit on the run page.

## Do the same locally

Use Node 22.23.3. The output folder must be empty.

```bash
npm ci
npm run verifier:test && npm run checkout:test
npm run release:pack -- --out release-files
```
