import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('practice works offline at phone width without wallet, network, or storage access', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const calls = { fetch: 0, xhr: 0, storage: 0, wallet: 0 };
    window.__practiceCalls = calls;

    const fetch = window.fetch.bind(window);
    window.fetch = (...args) => {
      calls.fetch += 1;
      return fetch(...args);
    };

    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (...args) {
      calls.xhr += 1;
      return open.apply(this, args);
    };

    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (...args) {
      calls.storage += 1;
      return setItem.apply(this, args);
    };

    Object.defineProperty(window, 'freighterApi', {
      configurable: true,
      get() {
        calls.wallet += 1;
        return {};
      }
    });
  });

  await page.goto('/learn/practice');
  await expect(page.getByRole('heading', { name: 'Practice a payment before using a wallet' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Practice-only simulation notice' })).toContainText('Nothing here connects to a wallet or ledger');
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => {
    window.__practiceCalls.fetch = 0;
    window.__practiceCalls.xhr = 0;
    window.__practiceCalls.storage = 0;
    window.__practiceCalls.wallet = 0;
    window.__practiceBaselineStorage = JSON.stringify(
      Array.from({ length: localStorage.length }, (_, index) => {
        const key = localStorage.key(index);
        return [key, key === null ? null : localStorage.getItem(key)];
      })
    );
  });
  await context.setOffline(true);

  await page.getByLabel('Recipient address').focus();
  await page.getByLabel('Recipient address').fill('GFAKE-PRACTICE-ONLY-NOT-A-REAL-ADDRESS');
  await page.getByLabel('Exact amount (pretend XLM)').fill('10.00');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Review the pretend payment' })).toBeVisible();
  await page.getByRole('button', { name: 'Approve with pretend wallet' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'A pretend wallet approves the example' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue to simulated submission' }).press('Enter');
  await page.getByRole('button', { name: 'Simulate an uncertain response' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'The result is uncertain' })).toBeVisible();
  await expect(page.getByText('Do not pay twice to resolve an uncertain result.')).toBeVisible();
  await expect(page.getByText('PRACTICE-HASH-NOT-A-REAL-TRANSACTION')).toBeVisible();

  const answers = [
    'It identifies a transaction to look up, but is not proof that the expected payment settled.',
    'The full intended destination and the destination shown in independently retrieved payment evidence.',
    'No. Check the issuer as well as the asset code.',
    'Check the original transaction hash and wait for independent evidence; do not pay twice.'
  ];
  for (let index = 0; index < answers.length; index += 1) {
    await page.getByRole('radio', { name: answers[index] }).check();
    await page.getByRole('button', { name: 'Check answer' }).nth(index).press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Correct.' }).nth(index)).toBeVisible();
  }

  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')).toEqual([]);

  const audit = await page.evaluate(() => ({
    calls: window.__practiceCalls,
    currentStorage: JSON.stringify(
      Array.from({ length: localStorage.length }, (_, index) => {
        const key = localStorage.key(index);
        return [key, key === null ? null : localStorage.getItem(key)];
      })
    ),
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }));
  expect(audit.calls).toEqual({ fetch: 0, xhr: 0, storage: 0, wallet: 0 });
  expect(audit.currentStorage).toBe(await page.evaluate(() => window.__practiceBaselineStorage));
  expect(audit.scrollWidth).toBeLessThanOrEqual(audit.clientWidth);
});

test('accepted practice result stays labeled as a simulation', async ({ page }) => {
  await page.goto('/learn/practice');
  await page.getByLabel('Recipient address').fill('GFAKE-PRACTICE-ONLY-NOT-A-REAL-ADDRESS');
  await page.getByLabel('Exact amount (pretend XLM)').fill('10.00');
  await page.getByRole('button', { name: 'Continue to review' }).click();
  await page.getByRole('button', { name: 'Approve with pretend wallet' }).click();
  await page.getByRole('button', { name: 'Continue to simulated submission' }).click();
  await page.getByRole('button', { name: 'Simulate an accepted response' }).click();

  await expect(page.getByRole('heading', { name: 'The pretend ledger matches' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Practice verified · simulated ledger only');
  await expect(page.getByRole('complementary', { name: 'Practice-only simulation notice' })).toContainText('Nothing here connects to a wallet or ledger');
});
