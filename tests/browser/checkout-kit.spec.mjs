import { expect, test } from '@playwright/test';

test('checkout example creates a request and detects a fixture only as a possible match', async ({ page }) => {
  await page.goto('/examples/checkout');
  await expect(page.getByRole('heading', { name: 'Small batch coffee' })).toBeVisible();
  await expect(page.getByText('12.50 XLM')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open reusable Feyo payment request' })).toHaveAttribute('href', /#v=1&network=testnet/);
  await page.getByRole('button', { name: 'Start fixture watch' }).click();
  await expect(page.getByTestId('checkout-status')).toHaveText('possible match found');
  await expect(page.getByText(/Fixture: 1 possible matching payment detected/)).toBeVisible();
  await expect(page.getByText(/does not prove that this order was paid/)).toBeVisible();
  await expect(page.getByText(/never holds keys, signs or submits transactions/)).toBeVisible();
  await page.getByRole('button', { name: 'Stop watch' }).click();
});
