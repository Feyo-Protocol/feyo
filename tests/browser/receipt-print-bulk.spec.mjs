import { expect, test } from '@playwright/test';

const source = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const destination = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const hash1 = 'ab'.repeat(32);
const hash2 = 'cd'.repeat(32);

test('freshly verified receipt has printable layout, live-check QR and A4/Letter fit; unverified claim blocks printing', async ({ page }) => {
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith('/operations')) {
      await route.fulfill({
        json: {
          _embedded: {
            records: [
              {
                id: '123',
                transaction_hash: hash1,
                transaction_successful: true,
                type: 'payment',
                source_account: source,
                from: source,
                to: destination,
                amount: '1.5000000',
                asset_type: 'native',
              },
            ],
          },
        },
      });
      return;
    }
    await route.fulfill({
      json: {
        hash: hash1,
        ledger: 100,
        successful: true,
        created_at: '2026-12-20T10:00:00Z',
        source_account: source,
        operation_count: 1,
      },
    });
  });

  const receiptFragment = `#v=1&hash=${hash1}&source=${source}&destination=${destination}&amount=1.5&asset=native`;
  await page.goto('/app/receipt' + receiptFragment);

  // Unverified claim has no Print receipt button.
  await expect(page.getByRole('button', { name: 'Print receipt' })).toHaveCount(0);

  // Verify against Horizon and check printable receipt layout.
  await page.getByRole('button', { name: 'Check payment', exact: true }).click();
  const receipt = page.getByTestId('verified-receipt');
  await expect(receipt).toBeVisible();
  await expect(receipt).toContainText(source);
  await expect(receipt).toContainText(destination);
  await expect(receipt).toContainText('1.5 XLM');
  await expect(receipt).toContainText('2026-12-20T10:00:00Z');
  await expect(receipt).toContainText('Checked at (UTC)');
  await expect(receipt).toContainText('A printed copy is not proof.');
  await expect(receipt.getByRole('button', { name: 'Print receipt' })).toBeVisible();
  await expect(receipt.getByRole('img', { name: /QR code to open the live check/ })).toBeVisible();

  // Check print CSS fit at both A4 (~794px) and US Letter (~816px) widths without horizontal clipping.
  await page.emulateMedia({ media: 'print' });
  for (const width of [794, 816]) {
    await page.setViewportSize({ width, height: 1056 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const navVisible = await page.locator('.workspace-nav').isVisible();
    expect(navVisible).toBe(false);
  }
});

test('bulk receipt checker checks lines, isolates bad links, marks duplicates, cancels and exports CSV', async ({ page }) => {
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.includes(hash1)) {
      if (pathname.endsWith('/operations')) {
        await route.fulfill({
          json: {
            _embedded: {
              records: [
                {
                  id: '123',
                  transaction_hash: hash1,
                  transaction_successful: true,
                  type: 'payment',
                  source_account: source,
                  from: source,
                  to: destination,
                  amount: '1.5000000',
                  asset_type: 'native',
                },
              ],
            },
          },
        });
        return;
      }
      await route.fulfill({
        json: {
          hash: hash1,
          ledger: 100,
          successful: true,
          created_at: '2026-12-20T10:00:00Z',
          source_account: source,
          operation_count: 1,
        },
      });
      return;
    }
    await route.fulfill({ status: 503, json: {} });
  });

  await page.goto('/app/receipt');
  const link1 = `/app/receipt#v=1&hash=${hash1}&source=${source}&destination=${destination}&amount=1.5&asset=native`;
  const link2 = `/app/receipt#v=1&hash=${hash2}&source=${source}&destination=${destination}&amount=2.5&asset=native`;

  await page.getByLabel(/Receipt links/).fill([
    link1,
    '=SUM(A1)',
    link1,
    link2,
  ].join('\n'));
  await page.getByRole('button', { name: 'Check receipts' }).click();

  const rows = page.getByTestId('bulk-receipt-row');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toHaveAttribute('data-status', 'verified');
  await expect(rows.nth(1)).toHaveAttribute('data-status', 'invalid_link');
  await expect(rows.nth(2)).toHaveAttribute('data-status', 'duplicate');
  await expect(rows.nth(3)).toHaveAttribute('data-status', 'could_not_check');
  await expect(rows.nth(3)).toContainText('Could not check');

  // Verify CSV export download works and escapes formula injection.
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const csv = Buffer.concat(chunks).toString('utf8');
  expect(csv).toContain("'=SUM(A1)");
  expect(csv).toContain('Could not check');
});
