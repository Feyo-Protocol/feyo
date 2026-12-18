import { test, expect } from '@playwright/test';

// Incoming payments (#71): read-only, fixtures only. A listed row is never a receipt.
const walletAddress = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const alternateWallet = 'GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3';
const sender = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const issuer = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const otherIssuer = 'GDMTVHLWJTHSUDMZVVMXXH6VJHA2ZV3HNG5LYNAZ6RTWB7GISM6PGTUV';

const record = (id, extra = {}) => ({ id: String(id), paging_token: String(id), type: 'payment', transaction_successful: true,
  transaction_hash: String(id).padStart(64, 'c'), from: sender, to: walletAddress, amount: '5.0000000', asset_type: 'native',
  created_at: '2026-12-18T10:00:00Z', ...extra });
const usdc = (id, issuerAddress, amount = '25.5000000') => record(id, { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuerAddress, amount });

async function setup(page, history, { holdPaymentsFor } = {}) {
  await page.addInitScript((address) => {
    window.freighter = true;
    window.__feyoMockWallet = { address };
    window.addEventListener('message', (event) => {
      const request = event.data;
      if (event.source !== window || request?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;
      let response = {};
      if (request.type === 'REQUEST_ACCESS' || request.type === 'REQUEST_PUBLIC_KEY') response = { publicKey: window.__feyoMockWallet.address };
      else if (request.type === 'REQUEST_CONNECTION_STATUS') response = { isConnected: true };
      else if (request.type === 'REQUEST_ALLOWED_STATUS') response = { isAllowed: true };
      else if (request.type === 'REQUEST_NETWORK_DETAILS') response = { networkDetails: { network: 'TESTNET', networkUrl: 'https://horizon-testnet.stellar.org', networkPassphrase: 'Test SDF Network ; September 2015' } };
      window.postMessage({ source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: request.messageId, ...response }, window.location.origin);
    });
  }, walletAddress);
  const state = { writes: [], paymentRequests: [], release: null };
  const gate = holdPaymentsFor ? new Promise((resolve) => { state.release = resolve; }) : null;
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET' || url.pathname.startsWith('/transactions')) { state.writes.push(url.pathname); await route.abort(); return; }
    const payments = url.pathname.match(/^\/accounts\/(G[A-Z2-7]{55})\/payments$/);
    if (payments) {
      state.paymentRequests.push(url.search);
      if (gate && payments[1] === holdPaymentsFor) await gate;
      const records = payments[1] === walletAddress ? history : [];
      const cursor = url.searchParams.get('cursor');
      const start = cursor ? records.findIndex((r) => r.paging_token === cursor) + 1 : 0;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ _embedded: { records: records.slice(start, start + Number(url.searchParams.get('limit'))) } }) });
      return;
    }
    const account = url.pathname.split('/').pop();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ account_id: account, sequence: '1', balances: [{ asset_type: 'native', balance: '50.0000000' }] }) });
  });
  await page.goto('/app');
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(walletAddress);
  return state;
}

const panel = (page) => page.locator('#incoming');
const rows = (page) => page.getByTestId('incoming-payment');

test('pages newest first without duplicates and reports left-out records', async ({ page }) => {
  const history = [
    ...Array.from({ length: 20 }, (_, i) => record(900 - i)),
    record(870, { type: 'path_payment_strict_send' }), record(869, { from: walletAddress, to: sender }), record(868, { amount: 'bad' }),
    record(867, { amount: '7.0000000' }),
  ];
  const state = await setup(page, history);
  await panel(page).getByRole('button', { name: 'Load recent payments' }).click();
  await expect(rows(page)).toHaveCount(20);
  await expect(rows(page).first()).toContainText('5.0000000 XLM');
  await panel(page).getByRole('button', { name: 'Load more' }).click();
  await expect(rows(page)).toHaveCount(21);
  await expect(rows(page).last()).toContainText('7.0000000 XLM');
  await expect(panel(page)).toContainText('3 other records were left out: 1 outgoing, 1 path payment, 1 could not be read.');
  expect(state.paymentRequests[1]).toContain('cursor=881');
  await panel(page).getByRole('button', { name: '↻ Refresh' }).click();
  await expect(rows(page)).toHaveCount(20);
  expect(state.writes).toEqual([]);
});

test('filter shows every payment that matches the exact amount, code and issuer', async ({ page }) => {
  await setup(page, [usdc(10, issuer), usdc(9, otherIssuer), usdc(8, issuer, '25.5000001'), usdc(7, issuer), record(6, { amount: '25.5000000' })]);
  await panel(page).getByRole('button', { name: 'Load recent payments' }).click();
  await expect(rows(page)).toHaveCount(5);
  await page.getByLabel('Asset', { exact: true }).and(page.locator('#incoming-filter-asset')).selectOption('issued');
  await page.getByLabel('Exact asset code').fill('USDC');
  await page.getByLabel('Full asset issuer').fill(issuer);
  await page.getByLabel('Exact amount').and(page.locator('#incoming-filter-amount')).fill('25.5');
  await expect(rows(page)).toHaveCount(2);
  await expect(panel(page)).toContainText('2 loaded payments match this amount and asset.');
  await expect(panel(page)).toContainText('a match does not show that a particular request was paid');
  await expect(panel(page)).toContainText('More than one payment matches; all are shown.');
  await expect(rows(page).filter({ hasText: otherIssuer })).toHaveCount(0);
  await expect(panel(page)).not.toContainText(/invoice paid|verified/i);
});

test('open in Verify fills the form but produces no result until the user checks', async ({ page }) => {
  await setup(page, [usdc(10, issuer)]);
  await panel(page).getByRole('button', { name: 'Load recent payments' }).click();
  await rows(page).first().getByRole('button', { name: 'Open in Verify' }).click();
  await expect(page.locator('#verification-hash')).toHaveValue('10'.padStart(64, 'c'));
  await expect(page.locator('#verification-hash')).toBeFocused();
  await expect(page.locator('#verification-source')).toHaveValue(sender);
  await expect(page.locator('#verification-destination')).toHaveValue(walletAddress);
  await expect(page.locator('#verification-asset-type')).toHaveValue('issued');
  await expect(page.locator('#verify')).not.toContainText('Verified');
});

test('switching account clears the list and ignores a late response', async ({ page }) => {
  const state = await setup(page, [record(10)], { holdPaymentsFor: walletAddress });
  await panel(page).getByRole('button', { name: 'Load recent payments' }).click();
  await expect(panel(page)).toContainText('Reading received payments');
  await page.evaluate((address) => Object.assign(window.__feyoMockWallet, { address }), alternateWallet);
  await expect(page.getByTestId('wallet-public-address')).toHaveText(alternateWallet, { timeout: 10_000 });
  state.release();
  await expect(panel(page).getByRole('button', { name: 'Load recent payments' })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(rows(page)).toHaveCount(0);
  await expect(panel(page)).not.toContainText('Reading received payments');
});

test('a stalled incoming lookup can be cancelled and retried without a late result', async ({ page }) => {
  const state = await setup(page, [record(10)], { holdPaymentsFor: walletAddress });
  await panel(page).getByRole('button', { name: 'Load recent payments' }).click();
  await expect(panel(page)).toContainText('Reading received payments');
  await panel(page).getByRole('button', { name: 'Cancel payment lookup' }).click();
  await expect(panel(page)).toContainText('Payment lookup cancelled');
  await expect(panel(page).getByRole('button', { name: 'Load recent payments' })).toBeEnabled();
  state.release();
  await page.waitForLoadState('networkidle');
  await expect(rows(page)).toHaveCount(0);
  await panel(page).getByRole('button', { name: 'Load recent payments' }).click();
  await expect(rows(page)).toHaveCount(1);
});
