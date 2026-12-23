import { test, expect } from '@playwright/test';
import { recipientAddress } from './helpers/payment-fixtures.mjs';

test('the sales counter is in the menu, keeps a sale over a reload, recovers its connection and can be deleted', async ({ page }) => {
  let offline = false;
  await page.route('https://horizon-testnet.stellar.org/**', route => offline
    ? route.fulfill({ status: 503, json: {} })
    : route.fulfill({ json: { _embedded: { records: [] } } }));

  await page.goto('/app');
  await page.getByText('Workspace pages', { exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace menu' }).getByRole('link', { name: 'Sales counter' })).toHaveAttribute('href', '/app/counter');

  await page.goto('/app/counter');
  await page.getByLabel('Recipient Testnet address').fill(recipientAddress);
  await page.getByRole('button', { name: 'Save counter settings' }).click();
  await page.getByRole('button', { name: '5', exact: true }).click();
  await page.getByRole('button', { name: 'Show QR' }).click();
  await expect(page.getByText('Waiting for Testnet payment…')).toBeVisible();

  offline = true;
  await page.reload();
  await expect(page.getByText('Connection lost', { exact: true })).toBeVisible();
  offline = false;
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await expect(page.getByText('Waiting for Testnet payment…')).toBeVisible();

  await page.goto('/app/privacy');
  const counter = page.getByTestId('privacy-category-sales-counter');
  await expect(counter).toContainText('2 saved items');
  await counter.getByRole('button', { name: 'Delete Sales counter' }).click();
  await counter.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(counter).toContainText('0 saved items');
  await page.goto('/app/counter');
  await expect(page.getByLabel('Recipient Testnet address')).toHaveValue('');
});
