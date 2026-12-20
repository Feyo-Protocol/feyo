import { existsSync, readdirSync } from 'node:fs';
import { installMockFreighter } from './freighter.mjs';

const source = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const destination = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const hash = 'ab'.repeat(32);
const receipt = `/app/receipt#v=1&hash=${hash}&source=${source}&destination=${destination}&amount=1&asset=native`;

/** Every /app page on disk, so a page added later is scanned without editing a list. */
function workspacePages(directory = 'src/app/app', route = '/app') {
  return [
    ...(existsSync(`${directory}/page.tsx`) ? [route] : []),
    ...readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      .flatMap((entry) => workspacePages(`${directory}/${entry.name}`, `${route}/${entry.name}`)),
  ];
}
export const PAGES = ['/', '/docs', '/docs/payments', '/docs/api', ...workspacePages()];

/** Fixture ledger: one verifiable payment, funded accounts, or no network at all. */
export async function ledger(page, { offline = false } = {}) {
  await page.route('https://soroban-testnet.stellar.org/**', (route) => route.abort());
  await page.route('https://horizon-testnet.stellar.org/**', (route) => {
    if (offline || route.request().method() !== 'GET') return route.abort();
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/operations')) return route.fulfill({ json: { _embedded: { records: [{ id: '123', transaction_hash: hash, transaction_successful: true, type: 'payment', source_account: source, from: source, to: destination, amount: '1.0000000', asset_type: 'native' }] } } });
    if (path.startsWith('/transactions/')) return route.fulfill({ json: { hash, ledger: 100, successful: true, created_at: '2026-12-19T10:00:00Z', source_account: source, operation_count: 1 } });
    if (path.startsWith('/accounts/')) return route.fulfill({ json: { account_id: path.split('/').pop(), sequence: '100', subentry_count: 0, thresholds: { med_threshold: 1 }, signers: [], balances: [{ asset_type: 'native', balance: '100.0000000', buying_liabilities: '0', selling_liabilities: '0' }] } });
    return route.fulfill({ status: 404, json: {} });
  });
}

async function connect(page) {
  await page.getByRole('button', { name: 'Connect Freighter', exact: true }).click();
  await page.getByTestId('wallet-public-address').waitFor();
}
const wrongNetwork = async (page) => {
  await page.evaluate(() => { window.__feyoMockWallet.network = 'PUBLIC'; window.__feyoMockWallet.passphrase = 'Public Global Stellar Network ; September 2015'; });
  await page.getByRole('button', { name: 'Connect Freighter', exact: true }).click();
  await page.locator('.wallet-error-alert').first().waitFor();
};

/** States beyond the first view. `error: true` marks the error state of a workspace page. */
export const STATES = [
  { name: 'workspace form errors', path: '/app', error: true, run: async (page) => {
    await page.getByRole('button', { name: /Create local draft/ }).click();
    await page.locator('#recipient-error').waitFor();
    await page.getByRole('button', { name: /Verify expected payment/ }).click();
    await page.locator('#verification-hash-help.field-error').waitFor();
  } },
  { name: 'workspace wrong network', path: '/app', wallet: true, error: true, run: wrongNetwork },
  { name: 'workspace Horizon offline', path: '/app', wallet: true, offline: true, error: true, run: async (page) => { await connect(page); await page.locator('.balance-message.error').waitFor(); } },
  { name: 'workspace connected with a draft', path: '/app', wallet: true, run: async (page) => {
    await connect(page);
    await page.locator('.balance-row').first().waitFor();
    await page.locator('#recipient').fill(destination);
    await page.locator('#amount').fill('1');
    await page.getByRole('button', { name: /Create local draft/ }).click();
    await page.locator('.session-drafts-list li').waitFor();
  } },
  { name: 'assets search failed', path: '/app/assets', offline: true, error: true, run: async (page) => {
    await page.locator('#asset-search-code').fill('USDC');
    await page.getByRole('button', { name: 'Search Testnet assets' }).click();
    await page.getByText(/unavailable/i).first().waitFor();
  } },
  { name: 'batch invalid rows', path: '/app/batch', wallet: true, error: true, run: async (page) => {
    await connect(page);
    await page.locator('#batch-csv').fill('recipient,amount,asset\nGBAD,0,XLM');
    await page.getByRole('button', { name: 'Validate and build preview' }).click();
    await page.getByText(/Row 2 · recipient/).waitFor();
  } },
  { name: 'inspector invalid XDR', path: '/app/inspect', error: true, run: async (page) => {
    await page.getByTestId('inspect-xdr').fill('not xdr');
    await page.getByRole('button', { name: 'Explain transaction' }).click();
    await page.locator('main [role=alert]').waitFor();
  } },
  { name: 'receipt invalid link', path: '/app/receipt#invalid', error: true, run: (page) => page.getByRole('heading', { name: 'Invalid receipt link' }).waitFor() },
  { name: 'receipt verified', path: receipt, run: async (page) => {
    await page.getByRole('button', { name: 'Check payment', exact: true }).click();
    await page.getByTestId('verified-receipt').waitFor();
  } },
  { name: 'receive wrong network', path: '/app/receive', wallet: true, error: true, run: wrongNetwork },
  { name: 'receive connected', path: '/app/receive', wallet: true, run: connect },
  { name: 'request form error', path: '/app/requests', error: true, run: async (page) => {
    await page.getByRole('button', { name: 'Create request link' }).click();
    await page.locator('main [role=status]').filter({ hasText: /\S/ }).first().waitFor();
  } },
  { name: 'recipients import with an invalid row', path: '/app/recipients', error: true, run: async (page) => {
    await page.getByLabel('Recipients CSV file').setInputFiles({ name: 'recipients.csv', mimeType: 'text/csv', buffer: Buffer.from(`label,address\nAda,${destination}\nBad,GBAD`) });
    await page.locator('tr[data-status="invalid"]').waitFor();
  } },
  { name: 'service status unavailable', path: '/app/status', offline: true, error: true, run: (page) => page.locator('[data-testid="status-horizon"][data-state="unavailable"]').waitFor() },
  { name: 'page not found', path: '/app/nope', error: true, run: (page) => page.locator('.not-found-links').waitFor() },
  { name: 'request link invalid', path: '/app/requests#v=bad', error: true, run: (page) => page.getByRole('heading', { name: 'Cannot open payment request' }).waitFor() },
];

export async function openState(page, state, theme) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((choice) => localStorage.setItem('feyo.theme.v1', choice), theme);
  await ledger(page, state);
  if (state.wallet) await installMockFreighter(page, source);
  await page.goto(state.path);
  await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: 'attached' });
  await state.run?.(page);
}
