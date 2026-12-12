import { test, expect } from '@playwright/test';

const recipient = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const fragment = `#v=1&network=testnet&asset=XLM&to=${recipient}&amount=1.8700001`;

test('merchant creates a link; payer explicitly imports it without wallet signing or submission', async ({ page }) => {
  const posts = [];
  await page.route('https://horizon-testnet.stellar.org/**', async route => {
    if (route.request().method() !== 'GET') posts.push(route.request().method());
    await route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto('/app/requests');
  await page.getByLabel('Recipient public address').fill(recipient);
  await page.getByLabel('Exact amount in XLM').fill('1.8700001');
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByLabel('Shareable request link')).toHaveValue(new RegExp('/app/requests#v=1&network=testnet&asset=XLM'));
  await page.getByRole('link', { name: 'Open request for review' }).click();
  await expect(page.getByRole('heading', { name: 'Review this payment request' })).toBeVisible();
  await expect(page.locator('#recipient')).toHaveValue('');
  await expect(page.locator('#amount')).toHaveValue('');
  await expect(page.locator('.session-drafts')).toContainText('Session drafts (0)');
  await page.getByRole('button', { name: 'Use request details' }).click();
  await expect(page.locator('#recipient')).toHaveValue(recipient);
  await expect(page.locator('#amount')).toHaveValue('1.8700001');
  await expect(page.locator('#recipient')).toBeFocused();
  await expect(page.getByRole('button', { name: /Sign in Freighter/ })).toHaveCount(0);
  await page.getByRole('link', { name: 'Balances', exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp('/app/requests' + fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  expect(posts).toEqual([]);
});

test('invalid request has no payment controls and changing fragments resets imported fields', async ({ page }) => {
  await page.goto('/app/requests' + fragment + '&status=verified');
  await expect(page.getByRole('heading', { name: 'Cannot open payment request' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Freighter' })).toHaveCount(0);
  await page.evaluate(hash => { window.location.hash = hash; }, fragment);
  await page.getByRole('button', { name: 'Use request details' }).click();
  await expect(page.locator('#amount')).toHaveValue('1.8700001');
  await page.evaluate(hash => { window.location.hash = hash; }, fragment.replace('1.8700001', '2'));
  await expect(page.locator('#amount')).toHaveValue('');
  await expect(page.locator('.request-panel')).toContainText('2 XLM');
});

test('editing invalidates a generated link; request UI fits a mobile screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/app/requests');
  await page.getByLabel('Recipient public address').fill(recipient);
  await page.getByLabel('Exact amount in XLM').fill('1');
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByLabel('Shareable request link')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByLabel('Exact amount in XLM').fill('0');
  await expect(page.getByLabel('Shareable request link')).toHaveCount(0);
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByRole('status')).toContainText('greater than zero');
  await page.goto('/app/requests' + fragment);
  await expect(page.getByRole('button', { name: 'Use request details' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('copy reports clipboard success and denial without stale success after editing', async ({ page }) => {
  await page.addInitScript(() => {
    window.__copiedRequest = '';
    window.__copyMode = 'success';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => {
        if (window.__copyMode === 'deny') throw Error('Denied');
        window.__copiedRequest = text;
        if (window.__copyMode === 'pending') await new Promise(resolve => { window.__finishCopy = resolve; });
      }
    } });
  });
  await page.goto('/app/requests');
  await page.getByLabel('Recipient public address').fill(recipient);
  await page.getByLabel('Exact amount in XLM').fill('1');
  await page.getByRole('button', { name: 'Create request link' }).click();
  const link = await page.getByLabel('Shareable request link').inputValue();
  await page.getByRole('button', { name: 'Copy request link' }).click();
  await expect(page.getByRole('status')).toHaveText('Request link copied.');
  expect(await page.evaluate(() => window.__copiedRequest)).toBe(link);
  await page.evaluate(() => { window.__copyMode = 'deny'; });
  await page.getByRole('button', { name: 'Copy request link' }).click();
  await expect(page.getByRole('status')).toContainText('Could not copy');
  await page.evaluate(() => { window.__copyMode = 'pending'; });
  await page.getByRole('button', { name: 'Copy request link' }).click();
  await page.getByLabel('Exact amount in XLM').fill('2');
  await page.evaluate(() => window.__finishCopy());
  await expect(page.getByRole('status')).toBeEmpty();
  await expect(page.getByLabel('Shareable request link')).toHaveCount(0);
});
