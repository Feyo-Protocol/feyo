import { expect, test } from '@playwright/test';

const csv = [
  'recipient,amount,asset',
  'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ,1.25,XLM',
  'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ,2,XLM',
].join('\r\n');

test('batch workspace uploads and exposes the exact rows before build or signing', async ({ page }) => {
  await page.goto('/app/batch');
  await page.locator('#batch-file').setInputFiles({ name: 'payouts.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText('payouts.csv loaded. Review the parsed rows before building.')).toBeVisible();
  await expect(page.getByRole('table', { name: /Parsed CSV rows/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: '1.25' })).toBeVisible();
  await expect(page.getByRole('row', { name: /GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ/ }).getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validate and build preview' })).toBeDisabled();
});

test('batch example displays every uploaded row and a clearly-labelled fixture result', async ({ page }) => {
  await page.goto('/examples/batch');
  await page.locator('#batch-fixture-file').setInputFiles({ name: 'winners.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText('winners.csv loaded; inspect the rows below.')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Review every CSV row before the fixture result' })).toBeVisible();
  await page.getByRole('button', { name: 'Run fixture ledger result' }).click();
  await expect(page.getByRole('heading', { name: 'Fixture result' })).toBeVisible();
  await expect(page.getByText(/CSV row 2: operation 8000 verified/)).toBeVisible();
  await expect(page.getByText(/CSV row 3: operation 8001 verified/)).toBeVisible();
  await expect(page.getByText(/simulated, not on-ledger payments/)).toBeVisible();
});
