# SDK Package Release Artifacts Guide

Feyo packages two Stellar Testnet developer libraries from this repository:

- `@feyo/testnet-payment-verifier` (`packages/verifier`)
- `@feyo/testnet-checkout-kit` (`packages/checkout`)

Neither package is automatically published to npm, and no workflow creates a public GitHub Release or requires secrets.

## Generating checked tarballs locally

```bash
npm ci
npm run docs:api:check
npm run verifier:test
npm run checkout:test
npm run release:artifacts
```

This creates `release-artifacts/` containing:

- `feyo-testnet-payment-verifier-<version>.tgz`
- `feyo-testnet-checkout-kit-<version>.tgz`
- `SHA256SUMS.txt` (in standard `sha256sum` format)

Every packed tarball is validated by `src/lib/release/package-contents.ts`:

- Any unexpected file, test file, secret, or missing `.d.ts` declaration fails the build.
- Every package version must have a matching `## <version>` section in its `CHANGELOG.md`.

## Running the workflow on a fork or branch

1. Open **Actions → Build Checked Package Release Artifacts** (`.github/workflows/package-release-artifacts.yml`).
2. Click **Run workflow** on the branch you want to inspect.
3. Download the `feyo-sdk-release-artifacts` zip and verify the tarballs locally:

```bash
sha256sum -c SHA256SUMS.txt
```

4. Test installing a tarball in a clean temporary project (`npm install ./feyo-testnet-payment-verifier-*.tgz`).

## Updating API reference docs

When adding, renaming, or editing public exports in `packages/verifier/index.ts` or `packages/checkout/index.ts`:

1. Add or update the JSDoc description on the exported declaration (missing descriptions fail the generator).
2. Regenerate the MDX pages and search index:

```bash
npm run docs:api:generate
npm run docs:search:generate
```

CI runs `npm run docs:api:check` and `npm run docs:search:check` on every pull request so stale API documentation fails the build.
