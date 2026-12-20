import { test, expect } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { installMockFreighter, mockHorizon, issuerAddress, recipientAddress, testnetPassphrase } from './helpers/payment-fixtures.mjs';

test('wallet balance remains visible when pool shares are omitted', async ({ page }) => {
  await installMockFreighter(page);
  const posts = await mockHorizon(page, { sourceBalances: [
    { asset_type: 'native', balance: '50' },
    { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuerAddress, balance: '4' },
    { asset_type: 'liquidity_pool_shares', balance: '1' },
  ] });
  await page.goto('/app');
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.locator('#balances')).toContainText('1 liquidity pool position not shown.');
  await expect(page.locator('#balances')).toContainText('USDC');
  await expect(page.locator('#asset option')).toHaveCount(2);
  expect(posts).toEqual([]);
});

test('SEP-7 can be copied, refused, and opened for review without a draft', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const posts = await mockHorizon(page);
  await page.goto('/app/requests');
  await page.getByLabel('Recipient public address').fill(recipientAddress);
  await page.getByLabel('Exact amount in XLM').fill('1.8700001');
  await page.getByRole('button', { name: 'Create request link' }).click();
  const link = await page.getByLabel('SEP-7 payment link', { exact: true }).inputValue();
  await page.getByRole('button', { name: 'Copy SEP-7 link' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  const imported = page.getByLabel('Paste a Testnet SEP-7 payment link');
  await imported.fill(`web+stellar:pay?destination=${recipientAddress}&amount=1`);
  await page.getByRole('button', { name: 'Review SEP-7 request' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Missing Testnet network passphrase' })).toBeVisible();
  expect(link).toContain(encodeURIComponent(testnetPassphrase));
  await imported.fill(link);
  await page.getByRole('button', { name: 'Review SEP-7 request' }).click();
  await expect(page.getByRole('button', { name: 'Use request details' })).toBeVisible();
  await expect(page.locator('#recipient')).toHaveValue('');
  expect(posts).toEqual([]);
});

test('asset search pages without repeating issuers and supports comparisons', async ({ page }) => {
  const issuers = Array.from({ length: 11 }, () => Keypair.random().publicKey()).sort();
  const assets = issuers.map((issuer, index) => ({
    asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer,
    paging_token: String(index + 1), accounts: { authorized: index, unauthorized: 0, authorized_to_maintain_liabilities: 0 },
  }));
  await page.route('https://horizon-testnet.stellar.org/assets?**', route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    return route.fulfill({ json: { _embedded: { records: cursor === '10' ? assets.slice(9) : assets.slice(0, 10) } } });
  });
  await page.route('https://horizon-testnet.stellar.org/accounts/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (!path.includes(issuers[0])) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: path.endsWith('/transactions')
      ? { _embedded: { records: [{ created_at: '2026-12-01T12:00:00.000Z' }] } }
      : { account_id: issuers[0], home_domain: 'issuer.example', thresholds: { med_threshold: 1 }, signers: [{ weight: 1 }] } });
  });
  await page.goto('/app/assets');
  await page.getByLabel('Exact asset code').fill('USDC');
  await page.getByRole('button', { name: 'Search Testnet assets' }).click();
  await expect(page.getByRole('status')).toContainText('At least 10 issuers');
  await page.getByRole('button', { name: 'Load more issuers' }).click();
  await expect(page.getByRole('status')).toContainText('11 issuers');
  await expect(page.getByRole('checkbox')).toHaveCount(11);
  await page.getByRole('checkbox', { name: new RegExp(issuers[0]) }).check();
  await page.getByRole('checkbox', { name: new RegExp(issuers[10]) }).check();
  await expect(page.getByRole('region', { name: 'Selected issuer details' })).toContainText('Compare issuers');
  const comparison = page.getByRole('region', { name: 'Selected issuer details' });
  await expect(comparison.locator('article')).toHaveCount(2);
  await expect(comparison.locator('article').filter({ hasText: issuers[0] })).toContainText('issuer.example');
  const unavailableIssuer = comparison.locator('article').filter({ hasText: issuers[10] });
  await expect(unavailableIssuer.getByText('Loading…', { exact: true })).toHaveCount(0);
  await expect(unavailableIssuer).toContainText('Unavailable');
  const requestLinks = page.getByRole('link', { name: 'Create a payment request for this asset' });
  await expect(requestLinks).toHaveCount(2);
  await requestLinks.first().click();
  await expect(page.getByLabel('Exact asset code')).toHaveValue('USDC');
  await expect(page.getByLabel('Full asset issuer address')).toHaveValue(issuers[0]);
});
