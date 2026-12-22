import { test, expect } from '@playwright/test';

const hash = 'ab'.repeat(32);
const source = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const destination = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';

function transaction(hashOverride = hash) {
  return {
    hash: hashOverride,
    ledger: 123456,
    successful: true,
    created_at: '2026-12-20T10:00:00Z',
    source_account: source,
    operation_count: 1,
  };
}

function operation(hashOverride = hash) {
  return {
    id: '123456789',
    transaction_hash: hashOverride,
    transaction_successful: true,
    source_account: source,
    type: 'payment',
    from: source,
    to: destination,
    amount: '12.5000000',
    asset_type: 'native',
  };
}

test('docs playground verifies exact mocked Testnet evidence and renders the exact package result', async ({ page }) => {
  const requests = [];
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    requests.push(route.request().url());
    const url = new URL(route.request().url());
    if (url.pathname === `/transactions/${hash}`) return route.fulfill({ json: transaction() });
    if (url.pathname === `/transactions/${hash}/operations`) return route.fulfill({ json: { _embedded: { records: [operation()] } } });
    return route.fulfill({ status: 404, json: { detail: 'Resource not found' } });
  });
  await page.goto('/docs/playground');
  await expect(page.getByRole('heading', { name: 'Create a Testnet request link' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Verify an exact Testnet payment' })).toBeVisible();
  await page.getByRole('button', { name: 'Verify expected payment' }).click();
  await expect(page.locator('[data-verification-status="verified"]')).toBeVisible();
  await expect(page.locator('[data-verification-status="verified"]')).toContainText('Verified · Testnet');
  await expect(page.locator('[data-verification-status="verified"] pre')).toContainText('"status": "verified"');
  expect(requests).toHaveLength(2);
});

test('docs playground distinguishes a missing Testnet hash from a failed payment', async ({ page }) => {
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => route.fulfill({ status: 404, json: { detail: 'Resource not found' } }));
  await page.goto('/docs/playground');
  await page.getByRole('button', { name: 'Verify expected payment' }).click();
  await expect(page.locator('[data-verification-status="not_found"]')).toBeVisible();
  await expect(page.locator('[data-verification-status="not_found"]')).toContainText('not currently recorded by Testnet Horizon');
  await expect(page.locator('[data-verification-status="not_found"] pre')).toContainText('"status": "not_found"');
});

test('invalid verification values stop before Horizon and dynamic snippets safely escape input', async ({ page }) => {
  let horizonRequests = 0;
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => { horizonRequests += 1; await route.fulfill({ status: 404, json: {} }); });
  await page.goto('/docs/playground');
  const hostile = "bad'\" backtick ` $(touch SHOULD_NOT_EXIST)";
  await page.getByLabel('Transaction hash').fill(hostile);
  await page.getByLabel('Checkout page URL').fill(`https://shop.example/${hostile}`);
  await expect(page.getByLabel('Verifier code example').locator('pre')).toContainText('$(touch SHOULD_NOT_EXIST)');
  await expect(page.getByLabel('Checkout kit code example').locator('pre')).toContainText('backtick `');
  await expect(page.locator('main pre').locator('img, script')).toHaveCount(0);
  await page.getByRole('button', { name: 'Verify expected payment' }).click();
  await expect(page.locator('[data-verification-status="invalid_request"]')).toBeVisible();
  await expect(page.locator('[data-verification-status="invalid_request"] pre')).toContainText('"status": "invalid_request"');
  expect(horizonRequests).toBe(0);
});

test('request form uses the checkout package and copy examples follow edited inputs', async ({ page }) => {
  await page.goto('/docs/playground');
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByText('Exact checkout result object')).toBeVisible();
  await expect(page.locator('pre').filter({ hasText: '"ok": true' })).toContainText('"network": "testnet"');
  await page.getByLabel('Exact amount', { exact: true }).first().fill('3.125');
  await expect(page.getByLabel('Checkout kit code example').locator('pre')).toContainText('"3.125"');
  await expect(page.locator('[aria-labelledby="request-playground-title"] pre')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Developer playground' }).filter({ visible: true }).first()).toHaveAttribute('aria-current', 'page');
  await page.getByLabel('Documentation search').getByRole('combobox').fill('developer playground');
  await expect(page.getByRole('option', { name: /Developer playground/ }).first()).toBeVisible();
});
