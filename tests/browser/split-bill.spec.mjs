import { expect, test } from '@playwright/test';

const destination = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const payer1 = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const txHash = 'ab'.repeat(32);

test('create an equal split, survive reload, match one payment to one share, confirm and delete', async ({ page }) => {
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith('/payments')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          _embedded: {
            records: [
              {
                id: '701',
                paging_token: '701',
                transaction_hash: txHash,
                transaction_successful: true,
                type: 'payment',
                from: payer1,
                to: destination,
                amount: '5.0000000',
                asset_type: 'native',
                created_at: '2026-12-21T12:00:00Z',
              },
            ],
          },
        }),
      });
      return;
    }
    await route.fulfill({ status: 404, body: '{}' });
  });

  await page.goto('/app/split');
  await page.getByLabel('Bill name (optional, local only)').fill('Team Lunch');
  await page.getByLabel('Recipient public address').fill(destination);
  await page.getByLabel('Total amount in XLM').fill('10');
  await page.getByLabel('Person 1 name (optional, local only)').fill('Ada');
  await page.getByLabel('Person 2 name (optional, local only)').fill('Bola');
  await page.getByRole('button', { name: 'Create split links' }).click();

  const card = page.getByTestId('bill-split-card');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Team Lunch · 10 XLM');

  // Names stay local and never go into the generated request links.
  const links = await card.locator('.split-share-item a').evaluateAll((els) => els.map((a) => a.getAttribute('href') || ''));
  expect(links).toHaveLength(2);
  for (const href of links) {
    expect(href).toContain('#v=1&network=testnet&asset=XLM');
    expect(href).not.toContain('Ada');
    expect(href).not.toContain('Bola');
    expect(href).not.toContain('Team');
  }

  // Survives reload.
  await page.reload();
  await expect(page.getByTestId('bill-split-card')).toHaveCount(1);

  // One payment for two equal 5 XLM shares shows only one possible match.
  await card.getByRole('button', { name: 'Check incoming payments' }).click();
  const possibleShares = card.locator('[data-testid="split-share-item"][data-status="possible_match"]');
  const waitingShares = card.locator('[data-testid="split-share-item"][data-status="unpaid"]');
  await expect(possibleShares).toHaveCount(1);
  await expect(waitingShares).toHaveCount(1);
  await expect(possibleShares).toContainText('Possible match');

  // Confirm match and verify totals persist across reload.
  await possibleShares.getByRole('button', { name: 'Confirm match' }).click();
  await expect(card.locator('[data-testid="split-share-item"][data-status="confirmed"]')).toHaveCount(1);
  await expect(card.getByTestId('split-confirmed-total')).toHaveText('5 XLM');
  await expect(card.getByTestId('split-remaining-total')).toHaveText('5 XLM');

  await page.reload();
  await expect(page.getByTestId('split-confirmed-total')).toHaveText('5 XLM');
  await expect(page.getByTestId('split-remaining-total')).toHaveText('5 XLM');

  // Delete the split and confirm deletion persists.
  await page.getByRole('button', { name: 'Delete split Team Lunch' }).click();
  await expect(page.getByTestId('bill-split-card')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('bill-split-card')).toHaveCount(0);
});
