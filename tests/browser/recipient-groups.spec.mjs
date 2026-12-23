import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { Keypair } from '@stellar/stellar-sdk';
import { installMockFreighter } from './helpers/freighter.mjs';

const first = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const second = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const address = 'GAAAAAAAEMKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ';
const similar = 'GAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOKJ';
const csvFile = (text) => ({ name: 'team.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
const stored = (page) => page.evaluate(() => localStorage.getItem('feyo.testnet.contacts.v1'));

/** Fixture ledger. Every account is funded; any POST is refused and counted. */
async function horizon(page) {
  const calls = { posts: 0 };
  await page.route('https://horizon-testnet.stellar.org/**', (route) => {
    const request = route.request();
    if (request.method() === 'POST') { calls.posts += 1; return route.abort(); }
    const path = new URL(request.url()).pathname;
    if (path === '/fee_stats') return route.fulfill({ json: { last_ledger_base_fee: '100', fee_charged: { p70: '100' } } });
    if (path === '/ledgers') return route.fulfill({ json: { _embedded: { records: [{ sequence: 99, base_reserve_in_stroops: 5000000, closed_at: new Date().toISOString() }] } } });
    const account = path.split('/').pop();
    return route.fulfill({ json: { account_id: account, sequence: '100', subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, data: {}, thresholds: { med_threshold: 1 }, signers: [{ key: account, type: 'ed25519_public_key', weight: 1 }], balances: [{ asset_type: 'native', balance: '100', selling_liabilities: '0' }] } });
  });
  return calls;
}

test('CSV import, a group, and a decoded batch preview', async ({ page }) => {
  const calls = await horizon(page);
  const wallet = Keypair.random().publicKey();
  await installMockFreighter(page, wallet);
  await page.goto('/app/recipients');
  await page.getByLabel('Recipients CSV file').setInputFiles(csvFile(`label,address\n"Ada, Lagos",${first}\nBen,${second}\nBad,GBAD`));
  await expect(page.getByText('2 new, 0 existing, 1 invalid. Nothing is saved yet.')).toBeVisible();
  await expect(page.locator('tr[data-status="invalid"]')).toContainText('not a valid Stellar');
  expect(await stored(page)).toBeNull();
  await page.getByRole('button', { name: 'Save 2 new recipients' }).click();
  await expect(page.getByText('2 recipients saved.')).toBeVisible();

  await page.getByLabel('Group name').fill('Team');
  await page.getByRole('checkbox', { name: /Ada, Lagos/ }).check();
  await page.getByRole('checkbox', { name: /Ben/ }).check();
  await page.getByRole('button', { name: 'Save group' }).click();
  await page.getByRole('link', { name: 'Pay Team' }).click();

  await expect(page).toHaveURL(/\/app\/batch#group=Team$/);
  await page.getByRole('button', { name: 'Connect Freighter', exact: true }).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(wallet);
  await page.getByLabel('Amount for Ada, Lagos').fill('1.5');
  await page.getByRole('button', { name: 'Use these rows' }).click();
  await page.getByRole('button', { name: 'Validate and build preview' }).click();
  await expect(page.getByText(/Row 3 · amount/)).toBeVisible();

  await page.getByLabel('Amount for Ben').fill('2');
  await page.getByRole('button', { name: 'Use these rows' }).click();
  await page.getByRole('button', { name: 'Validate and build preview' }).click();
  const table = page.getByRole('table', { name: /Decoded transaction/ });
  await expect(table).toContainText(first);
  await expect(table).toContainText(second);
  expect(calls.posts).toBe(0);
});

test('cancel saves nothing, lookalikes need confirmation, export round-trips and delete updates groups', async ({ page }) => {
  await horizon(page);
  await page.addInitScript((saved) => { if (!localStorage.getItem('feyo.testnet.contacts.v1')) localStorage.setItem('feyo.testnet.contacts.v1', saved); }, JSON.stringify({ version: 1, contacts: [{ label: 'Shop', address }] }));
  await page.goto('/app/recipients');
  const before = await stored(page);
  const file = csvFile(`label,address\nOther shop,${similar}`);
  await page.getByLabel('Recipients CSV file').setInputFiles(file);
  await expect(page.getByRole('alert').filter({ hasText: 'Lookalike address' })).toContainText('Shop');
  const save = page.getByRole('button', { name: 'Save 1 new recipient' });
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel import' }).click();
  expect(await stored(page)).toBe(before);

  await page.getByLabel('Recipients CSV file').setInputFiles(file);
  await page.getByLabel(/I compared the full addresses/).check();
  await save.click();
  await expect(page.getByText('1 recipient saved.')).toBeVisible();

  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export 2 saved recipients' }).click();
  const exported = await readFile(await (await pending).path());
  await page.getByLabel('Recipients CSV file').setInputFiles({ name: 'again.csv', mimeType: 'text/csv', buffer: exported });
  await expect(page.getByText('0 new, 2 existing, 0 invalid. Nothing is saved yet.')).toBeVisible();

  await page.getByLabel('Group name').fill('Shops');
  await page.getByRole('checkbox', { name: /^Shop/ }).check();
  await page.getByRole('checkbox', { name: /Other shop/ }).check();
  await page.getByRole('button', { name: 'Save group' }).click();
  await expect(page.getByTestId('recipient-group')).toContainText('Shops (2)');
  await page.goto('/app');
  await page.getByText(/Saved recipients \(2\)/).click();
  await page.getByRole('button', { name: 'Delete Other shop' }).click();
  await page.goto('/app/recipients');
  await expect(page.getByTestId('recipient-group')).toContainText('Shops (1)');
});
