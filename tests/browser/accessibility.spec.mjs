import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { ledger, openState, PAGES, STATES } from './helpers/a11y-pages.mjs';

/** Every rule stays on. Only serious and critical findings fail the build. */
async function scan(page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
    .flatMap(({ id, nodes }) => nodes.map((node) => `${id}: ${node.target.join(' ')} — ${node.failureSummary}`));
}

for (const theme of ['light', 'dark']) {
  for (const path of PAGES) test(`${path} has no serious accessibility findings (${theme})`, async ({ page }) => {
    await openState(page, { path }, theme);
    expect(await scan(page)).toEqual([]);
  });
  for (const state of STATES) test(`${state.name} has no serious accessibility findings (${theme})`, async ({ page }) => {
    await openState(page, state, theme);
    expect(await scan(page)).toEqual([]);
  });
}

const theme = (page) => page.locator('html').getAttribute('data-theme');

test('the theme choice survives a reload and System follows changes live', async ({ page }) => {
  await ledger(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/app');
  const choice = page.getByLabel('Theme', { exact: true });
  await expect(choice).toHaveValue('system');
  expect(await theme(page)).toBe('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await choice.selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(choice).toHaveValue('light');
  expect(await theme(page)).toBe('light');
  await page.goto('/docs');
  await expect(page.getByLabel('Theme', { exact: true })).toHaveValue('light');
});

test('the theme is set before the page body exists and without a CSP violation', async ({ page }) => {
  await ledger(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => {
    localStorage.setItem('feyo.theme.v1', 'dark');
    window.violations = [];
    document.addEventListener('securitypolicyviolation', (event) => window.violations.push(event.effectiveDirective));
    new MutationObserver((_records, observer) => {
      if (!document.body) return;
      window.themeAtBody = document.documentElement.dataset.theme;
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto('/app', { waitUntil: 'networkidle' });
  expect(await page.evaluate(() => window.themeAtBody)).toBe('dark');
  expect(await page.evaluate(() => window.violations)).toEqual([]);
});

test('QR codes stay dark on light in the dark theme', async ({ page }) => {
  await openState(page, STATES.find((state) => state.name === 'receive connected'), 'dark');
  const qr = page.getByRole('img', { name: /QR/ }).first();
  await expect(qr).toBeVisible();
  expect(await qr.evaluate((svg) => [...new Set([...svg.querySelectorAll('rect')].map((rect) => getComputedStyle(rect).fill))])).toEqual(['rgb(255, 255, 255)', 'rgb(0, 0, 0)']);
});

for (const choice of ['light', 'dark']) test(`verified, warning and error colors differ (${choice})`, async ({ page }) => {
  await openState(page, { path: '/app' }, choice);
  const colors = await page.evaluate(() => ['ok', 'warn', 'danger'].map((name) => {
    const sample = document.createElement('p');
    sample.style.cssText = `color: var(--${name}-text); background: var(--${name}-bg); border: 1px solid var(--${name}-line)`;
    document.body.append(sample);
    const style = getComputedStyle(sample);
    return [style.color, style.backgroundColor, style.borderTopColor];
  }));
  for (const index of [0, 1, 2]) expect(new Set(colors.map((color) => color[index])).size).toBe(3);
});
