import { expect, test } from '@playwright/test';

const source = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const destination = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const hash = 'ab'.repeat(32);

/** Fixtures only. Records every POST, so a test can prove that nothing was submitted. */
async function fixtures(page, { rpcDown = false } = {}) {
  const calls = { posts: 0, reads: 0 };
  await page.route('https://horizon-testnet.stellar.org/**', (route) => {
    const request = route.request();
    if (request.method() === 'POST') { calls.posts += 1; return route.abort(); }
    calls.reads += 1;
    const path = new URL(request.url()).pathname;
    if (path === '/ledgers') return route.fulfill({ json: { _embedded: { records: [{ sequence: 4242, closed_at: new Date().toISOString() }] } } });
    if (path === '/fee_stats') return route.fulfill({ json: { fee_charged: { p50: '100' } } });
    if (path.endsWith('/operations')) return route.fulfill({ json: { _embedded: { records: [{ id: '123', transaction_hash: hash, transaction_successful: true, type: 'payment', source_account: source, from: source, to: destination, amount: '1.0000000', asset_type: 'native' }] } } });
    return route.fulfill({ json: { hash, ledger: 100, successful: true, created_at: '2026-12-19T10:00:00Z', source_account: source, operation_count: 1 } });
  });
  await page.route('https://soroban-testnet.stellar.org/**', (route) => rpcDown ? route.abort() : route.fulfill({ json: { jsonrpc: '2.0', id: 1, result: { status: 'healthy', latestLedger: 4242 } } }));
  return calls;
}

/** Makes the verification result throw while it renders, as a real rendering bug would. */
async function crashVerification(page) {
  await page.evaluate((address) => {
    window.__dateText = Date.prototype.toLocaleString;
    Date.prototype.toLocaleString = () => { throw new Error('crash for ' + address); };
  }, source);
  await page.locator('#verification-hash').fill(hash);
  await page.locator('#verification-source').fill(source);
  await page.locator('#verification-destination').fill(destination);
  await page.locator('#verification-amount').fill('1');
  await page.getByRole('button', { name: /Verify expected payment/ }).click();
  await expect(page.getByRole('heading', { name: 'Payment verification stopped working' })).toBeVisible();
}

test('a crash in one panel leaves the others working, hides details and never submits', async ({ page }) => {
  const calls = await fixtures(page);
  const printed = [];
  page.on('console', (message) => printed.push(message.text()));
  await page.goto('/app');
  await crashVerification(page);

  await expect(page.getByRole('heading', { name: 'Connect your wallet' })).toBeVisible();
  await page.locator('#recipient').fill(destination);
  await page.locator('#amount').fill('2');
  await page.getByRole('button', { name: /Create local draft/ }).click();
  await expect(page.getByText(/2 XLM draft created/)).toBeVisible();
  await expect(page.getByTestId('saved-attempt-warning')).toHaveCount(0);
  expect(printed.join('\n')).not.toContain(source);
  await expect(page.locator('body')).not.toContainText('crash for');

  await page.evaluate(() => { Date.prototype.toLocaleString = window.__dateText; });
  await page.getByRole('button', { name: 'Reload panel' }).click();
  await expect(page.locator('#verification-hash')).toBeVisible();
  expect(calls.posts).toBe(0);
});

test('with a saved attempt the warning appears, and reloading the panel does not submit it', async ({ page }) => {
  const calls = await fixtures(page);
  await page.addInitScript((address) => localStorage.setItem('feyo.testnet.payment-attempt.v1.' + address, 'unresolved'), source);
  await page.goto('/app');
  await crashVerification(page);
  await expect(page.getByTestId('saved-attempt-warning')).toContainText('Do not pay again yet');
  await page.evaluate(() => { Date.prototype.toLocaleString = window.__dateText; });
  await page.getByRole('button', { name: 'Reload panel' }).click();
  await expect(page.locator('#verification-hash')).toBeVisible();
  expect(calls.posts).toBe(0);
  expect(await page.evaluate((address) => localStorage.getItem('feyo.testnet.payment-attempt.v1.' + address), source)).toBe('unresolved');
});

test('unknown addresses return 404 and a useful page', async ({ page }) => {
  for (const path of ['/no-such-page', '/app/no-such-page', '/docs/no-such-page']) {
    const response = await page.goto(path);
    expect(response.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the Testnet workspace' })).toHaveAttribute('href', '/app');
  }
});

test('status shows one service up and the other down, and stops while the page is hidden', async ({ page }) => {
  await page.clock.install();
  const calls = await fixtures(page, { rpcDown: true });
  await page.goto('/app/status');
  await expect(page.getByTestId('status-horizon')).toContainText('Working');
  await expect(page.getByTestId('status-horizon')).toContainText('4242');
  await expect(page.getByTestId('status-horizon')).toContainText('100 stroops');
  await expect(page.getByTestId('status-rpc')).toContainText('Unavailable');

  const setVisibility = (value) => page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, value);
  await setVisibility('hidden');
  const before = calls.reads;
  await page.clock.runFor(120_000);
  expect(calls.reads).toBe(before);
  await setVisibility('visible');
  await expect.poll(() => calls.reads).toBeGreaterThan(before);
  expect(calls.posts).toBe(0);
});

test('a network error links to the status page', async ({ page }) => {
  await page.route('https://horizon-testnet.stellar.org/**', (route) => route.abort());
  await page.goto(`/app/receipt#v=1&hash=${hash}&source=${source}&destination=${destination}&amount=1&asset=native`);
  await page.getByRole('button', { name: 'Check payment', exact: true }).click();
  await expect(page.getByRole('link', { name: /Check Stellar service status/ })).toHaveAttribute('href', '/app/status');
});
