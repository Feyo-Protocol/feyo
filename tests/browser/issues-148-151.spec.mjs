import { test, expect } from '@playwright/test';

test('workspace exposes the security, token, anchor and template entry points without a wallet', async ({ page }) => {
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Security checkup' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Contract token balances' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Payment templates and reminders' })).toBeVisible();
  await expect(page.getByText(/never creates, signs or sends a transaction/i)).toBeVisible();
  await page.getByRole('button', { name: 'Open test anchor' }).click();
  await expect(page.getByRole('heading', { name: /stellar test anchor/i })).toBeVisible();
  await expect(page.getByText(/connect a testnet wallet to sign in/i)).toBeVisible();
});

test('account activity and hash inspector have wallet-free entry states', async ({ page }) => {
  await page.goto('/app/activity');
  await expect(page.getByRole('heading', { name: 'Account activity' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Freighter' })).toBeVisible();

  await page.goto('/app/inspect?hash=not-a-transaction-hash');
  await expect(page.getByRole('heading', { name: 'Transaction hash inspector' })).toBeVisible();
  await expect(page.getByText('The transaction hash is malformed.')).toBeVisible();
});
