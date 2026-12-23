import { expect, test } from '@playwright/test';
import { installMockFreighter } from './helpers/freighter.mjs';

const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const OTHER_ISSUER = 'GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3';
const ACCOUNT_A = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const ACCOUNT_B = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

test('order book covers empty book, full book with exact fractions and refuses wrong issuer', async ({ page }) => {
  let mode = 'empty';
  await page.route('https://horizon-testnet.stellar.org/order_book?**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const code = params.get('selling_asset_code') ?? params.get('buying_asset_code');
    const issuer = params.get('selling_asset_issuer') ?? params.get('buying_asset_issuer');
    if (mode === 'wrong-issuer') {
      await route.fulfill({
        json: {
          base: { asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: OTHER_ISSUER },
          counter: { asset_type: 'native' },
          bids: [],
          asks: [],
        },
      });
      return;
    }
    if (mode === 'empty') {
      await route.fulfill({
        json: {
          base: { asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: issuer },
          counter: { asset_type: 'native' },
          bids: [],
          asks: [],
        },
      });
      return;
    }
    await route.fulfill({
      json: {
        base: { asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: issuer },
        counter: { asset_type: 'native' },
        bids: [{ price_r: { n: 5, d: 2 }, price: '2.5000000', amount: '25.0000000' }],
        asks: [{ price_r: { n: 10, d: 3 }, price: '3.3333333', amount: '3.0000000' }],
      },
    });
  });

  await page.goto('/app/assets');
  await page.locator('#order-book-code').fill('USDC');
  await page.locator('#order-book-issuer').fill(ISSUER);
  await page.getByRole('button', { name: 'Load XLM order book' }).click();
  await expect(page.getByTestId('order-book-empty')).toBeVisible();

  mode = 'full';
  await page.getByRole('button', { name: 'Load XLM order book' }).click();
  await expect(page.getByTestId('order-book-buy-side')).toContainText('5/2');
  await expect(page.getByTestId('order-book-buy-side')).toContainText('25 XLM');
  await expect(page.getByTestId('order-book-buy-side')).toContainText('10 USDC');
  await expect(page.getByTestId('order-book-sell-side')).toContainText('10/3');
  await expect(page.getByTestId('order-book-sell-side')).toContainText('10 XLM');
  await expect(page.getByTestId('order-book-results')).toContainText('Testnet prices mean nothing in the real world');

  mode = 'wrong-issuer';
  await page.getByRole('button', { name: 'Load XLM order book' }).click();
  await expect(page.locator('#order-book [role="alert"]')).toContainText('different asset or issuer');
});

test('my open offers update when switching accounts and balances panel links to them', async ({ page }) => {
  await installMockFreighter(page, ACCOUNT_A);
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    if (pathname.endsWith(`/accounts/${ACCOUNT_A}/offers`)) {
      const nextPage = url.searchParams.has('cursor');
      await route.fulfill({
        json: {
          _embedded: {
            records: nextPage ? [
              {
                id: '201',
                paging_token: '201',
                seller: ACCOUNT_A,
                selling: { asset_type: 'native' },
                buying: { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER },
                amount: '30.0000000',
                price_r: { n: 1, d: 3 },
                price: '0.3333333',
              },
              {
                id: '202',
                paging_token: '202',
                seller: ACCOUNT_A,
                selling: { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER },
                buying: { asset_type: 'native' },
                amount: '5.0000000',
                price_r: { n: 2, d: 1 },
              },
              {
                id: '202',
                paging_token: '202',
                seller: ACCOUNT_A,
                selling: { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER },
                buying: { asset_type: 'native' },
                amount: '5.0000000',
                price_r: { n: 2, d: 1 },
              },
            ] : [
              {
                id: '201',
                paging_token: '201',
                seller: ACCOUNT_A,
                selling: { asset_type: 'native' },
                buying: { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER },
                amount: '30.0000000',
                price_r: { n: 1, d: 3 },
                price: '0.3333333',
              },
            ],
          },
        },
      });
      return;
    }
    if (pathname.endsWith(`/accounts/${ACCOUNT_B}/offers`)) {
      await route.fulfill({ json: { _embedded: { records: [] } } });
      return;
    }
    await route.fulfill({
      json: {
        account_id: pathname.split('/').pop(),
        sequence: '10',
        balances: [{ asset_type: 'native', balance: '100.0000000' }],
      },
    });
  });

  // Balances panel links to /app/assets#my-offers.
  await page.goto('/app');
  await expect(page.getByRole('link', { name: 'View my open offers' })).toHaveAttribute('href', '/app/assets#my-offers');

  await page.goto('/app/assets');
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.getByTestId('open-offer-item')).toHaveCount(1);
  await expect(page.getByTestId('offer-locked-balance')).toContainText('30 XLM locked in selling liabilities');
  await expect(page.getByTestId('open-offer-item')).toContainText('10 USDC');
  await page.getByRole('button', { name: 'Load more offers' }).click();
  await expect(page.getByTestId('open-offer-item')).toHaveCount(2);
  await expect(page.getByTestId('open-offer-item').nth(1)).toContainText('Offer #202');

  // Switch connected wallet to account B -> offers update cleanly.
  await page.evaluate((address) => Object.assign(window.__feyoMockWallet, { address }), ACCOUNT_B);
  await expect(page.getByTestId('wallet-public-address')).toHaveText(ACCOUNT_B, { timeout: 10_000 });
  await expect(page.getByTestId('my-offers-empty')).toBeVisible();
  await expect(page.getByTestId('open-offer-item')).toHaveCount(0);
});
