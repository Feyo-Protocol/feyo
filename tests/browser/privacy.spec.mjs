import { test, expect } from '@playwright/test';
import { installMockFreighter, mockHorizon, recipientAddress, walletAddress } from './helpers/payment-fixtures.mjs';

const hideKey = 'feyo.privacy.hide-balances.v1';
const contactsKey = 'feyo.testnet.contacts.v1';

test('privacy center lists saved-data categories and protects signed attempts', async ({ page }) => {
  await page.goto('/app/privacy');
  await page.evaluate(({ contactsKey }) => localStorage.setItem(contactsKey, JSON.stringify({ version: 1, contacts: [{ label: 'Recipient', address: 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ' }] })), { contactsKey });
  await page.reload();

  const categories = ['contacts', 'groups', 'history', 'templates', 'reminders', 'attempts', 'passkey-wallet', 'contract-tokens', 'preferences'];
  for (const category of categories) await expect(page.getByTestId(`privacy-category-${category}`)).toBeVisible();
  await expect(page.getByTestId('privacy-category-contacts')).toContainText('1 saved item');
  await expect(page.getByTestId('privacy-category-attempts').getByRole('button', { name: 'Delete Saved transaction attempts' })).toBeDisabled();
  await expect(page.getByRole('link', { name: 'Open encrypted backup settings' })).toHaveAttribute('href', '/app#backup-settings');
});

test('deleting saved data and changing the hide setting update another tab', async ({ page, context }) => {
  await page.goto('/app/privacy');
  const secondTab = await context.newPage();
  await secondTab.goto('/app/privacy');

  await page.getByRole('checkbox', { name: 'Hide balances and amounts' }).check();
  await expect(secondTab.getByRole('checkbox', { name: 'Hide balances and amounts' })).toBeChecked();
  await page.evaluate(({ contactsKey }) => localStorage.setItem(contactsKey, JSON.stringify({ version: 1, contacts: [{ label: 'Recipient', address: 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ' }] })), { contactsKey });
  await expect(secondTab.getByTestId('privacy-category-contacts')).toContainText('1 saved item');

  const contacts = page.getByTestId('privacy-category-contacts');
  await contacts.getByRole('button', { name: 'Delete Saved contacts' }).click();
  await contacts.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(contacts).toContainText('0 saved items');
  await expect(secondTab.getByTestId('privacy-category-contacts')).toContainText('0 saved items');
  expect(await secondTab.evaluate(({ contactsKey }) => localStorage.getItem(contactsKey), { contactsKey })).toBeNull();
});

test('hide amounts is remembered across workspace routes and never masks explicit payment review', async ({ page }) => {
  await page.addInitScript(({ hideKey }) => localStorage.setItem(hideKey, 'hidden'), { hideKey });
  await installMockFreighter(page);
  await mockHorizon(page);
  await page.goto('/app');
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(walletAddress);
  await expect(page.locator('#balances [data-testid="privacy-hidden-amount"]').first()).toBeVisible();
  await expect(page.locator('#balances')).not.toContainText('50.0000000');
  await expect(page.locator('#amount')).toHaveAttribute('type', 'password');

  await page.locator('#amount').fill('1.8700001');
  await page.getByLabel('Recipient G-address or muxed M-address').fill(recipientAddress);
  await page.getByRole('button', { name: /Create local draft/ }).click();
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await expect(preview).toContainText('Unsigned payment of 1.8700001 XLM');
  await expect(preview).toContainText('50.0000000 XLM');

  const routes = ['/app/receive', '/app/recipients', '/app/assets', '/app/activity', '/app/receipt', '/app/batch', '/app/requests', '/app/inspect', '/app/status', '/app/privacy'];
  for (const route of routes) {
    await page.goto(route);
    await expect.poll(() => page.evaluate(({ hideKey }) => localStorage.getItem(hideKey), { hideKey })).toBe('hidden');
  }
  await expect(page.locator('#request-amount')).toHaveAttribute('type', 'password');
  await expect(page.locator('#batch-csv')).toHaveAttribute('disabled', '');
  await expect(page.getByRole('checkbox', { name: 'Hide balances and amounts' })).toBeChecked();
});
