# Contributing to Feyo

Thanks for helping build open payment infrastructure. Feyo is early-stage, so clear documentation and small, reviewable changes are especially valuable.

For longer-term context, see the [product roadmap](docs/PRODUCT_ROADMAP.md) and [architecture decisions](docs/ARCHITECTURE_DECISIONS.md). Maintainer issue selection and review policies are documented in the [maintainer playbook](docs/MAINTAINER_PLAYBOOK.md). Do not assume an open GitHub issue is enrolled in any funded program.

## Development

Use Node.js 22.23.3 (the version in `.nvmrc` and CI) or a newer runtime satisfying `package.json`.

1. Fork the repository and create a focused branch.
2. Install dependencies with `npm install`.
3. Run the app with `npm run dev`.
4. Make the smallest change that solves the problem.
5. Run lint, docs link checks, tests, type checking, build, and `git diff --check`.
6. Open a pull request using the template.

### Verification commands

```bash
npm run lint          # Run ESLint across application and tests
npm run docs:check    # Validate internal MDX links, routes, and fragment anchors
npm test              # Run offline unit, component and SEO regression tests
npm run test:coverage # Optional Node built-in coverage report
npx tsc --noEmit      # Type-check TypeScript files
npm run build         # Build production Next.js application
npm run test:browser:install # Install the locked Playwright Chromium build
npm run test:browser:install:all # Also install Firefox and WebKit (Safari's engine)
npm run test:browser  # Run keyboard, navigation, mobile, and overflow checks
npm run test:browser -- --project=firefox  # Or --project=webkit / --project=mobile-chrome
git diff --check      # Check for whitespace and merge conflict markers
```

The test suite uses Node's existing runner, server-rendered React components, and the exact Playwright version in the lockfile. It requires no wallet, live network, keys, or funds. Payment verification tests inject deterministic Horizon fixtures. For example, changing the workspace's `noindex` metadata would fail an SEO regression test. Only set `NEXT_PUBLIC_SITE_URL` to your real HTTPS origin on production.

## Scope and safety

Do not add live payout behavior, custody of user private keys, or undocumented claims about payment/API/MCP functionality. Use mocks, fixtures, and test networks for future payment work. Flag security and regulatory implications in the pull request.

## Commit and pull requests

Use descriptive commits and explain the problem, the change, and verification in your pull request. Documentation changes should keep implemented, work-in-progress, and planned functionality clearly separated.

## Questions

Open a discussion or issue on [GitHub](https://github.com/Feyo-Protocol/feyo/issues) before starting a large or architectural change.


### Browser engines and page weight

CI installs the exact Playwright lockfile engines (Chromium, Firefox and WebKit) and runs a Pixel phone profile too. A dedicated wallet-free suite exercises landing/docs navigation, requests, fresh public-receipt verification and inspection in every engine. Legacy mixed navigation/receipt clipboard tests retain Chromium because the other automation engines do not support its clipboard permission grants; these full assertions remain unchanged on Chromium. Other suites retain their Chromium fixtures: wallet suites drive the Freighter bridge and ephemeral fixture signatures; camera suites use Chromium fake media; backup uses download/file restore fixtures. These limitations are not real-extension or real-phone evidence. No automatic retry hides failures.

`npm run test:browser:install:all` installs the engines. `npm run test:browser -- --project=firefox` selects one; the default runs the configured matrix. Use a supported Linux runner for the pinned engines.

`npm run test:page-weight` starts a production server and measures unique JavaScript responses requested on the five routes in `scripts/page-weight-limits.json`, reporting raw and gzip bytes. It checks each route's documented gzip budget and refuses Stellar XDR implementation in landing/docs scripts. This is cold first-load script weight, not all later tool downloads or a latency benchmark. Limits must be reviewed with the recorded before/after table rather than raised to hide growth.
