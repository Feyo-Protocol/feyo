import { test, expect } from '@playwright/test';

const recipient = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const fragment = `#v=1&network=testnet&asset=XLM&to=${recipient}&amount=1.8700001`;

test('merchant creates a link; payer explicitly imports it without wallet signing or submission', async ({ page }) => {
  const posts = [];
  await page.route('https://horizon-testnet.stellar.org/**', async route => {
    if (route.request().method() !== 'GET') posts.push(route.request().method());
    await route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto('/app/requests');
  await page.getByLabel('Recipient public address').fill(recipient);
  await page.getByLabel('Exact amount in XLM').fill('1.8700001');
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByLabel('Shareable request link')).toHaveValue(new RegExp('/app/requests#v=1&network=testnet&asset=XLM'));
  await page.getByRole('link', { name: 'Open request for review' }).click();
  await expect(page.getByRole('heading', { name: 'Review this payment request' })).toBeVisible();
  await expect(page.locator('#recipient')).toHaveValue('');
  await expect(page.locator('#amount')).toHaveValue('');
  await expect(page.locator('.session-drafts')).toContainText('Session drafts (0)');
  await page.getByRole('button', { name: 'Use request details' }).click();
  await expect(page.locator('#recipient')).toHaveValue(recipient);
  await expect(page.locator('#amount')).toHaveValue('1.8700001');
  await expect(page.locator('#recipient')).toBeFocused();
  await expect(page.getByRole('button', { name: /Sign in Freighter/ })).toHaveCount(0);
  const visibleBalances = page.getByRole('link', { name: 'Balances', exact: true }).filter({ visible: true });
  if (await visibleBalances.count() === 0) await page.locator('.workspace-mobile-menu summary').click();
  await page.getByRole('link', { name: 'Balances', exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(new RegExp('/app/requests' + fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  expect(posts).toEqual([]);
});

test('invalid request has no payment controls and changing fragments resets imported fields', async ({ page }) => {
  await page.goto('/app/requests' + fragment + '&status=verified');
  await expect(page.getByRole('heading', { name: 'Cannot open payment request' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Freighter' })).toHaveCount(0);
  await page.evaluate(hash => { window.location.hash = hash; }, fragment);
  await page.getByRole('button', { name: 'Use request details' }).click();
  await expect(page.locator('#amount')).toHaveValue('1.8700001');
  await page.evaluate(hash => { window.location.hash = hash; }, fragment.replace('1.8700001', '2'));
  await expect(page.locator('#amount')).toHaveValue('');
  await expect(page.locator('.request-panel')).toContainText('2 XLM');
});

test('editing invalidates a generated link; request UI fits a mobile screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/app/requests');
  await page.getByLabel('Recipient public address').fill(recipient);
  await page.getByLabel('Exact amount in XLM').fill('1');
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByLabel('Shareable request link')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByLabel('Exact amount in XLM').fill('0');
  await expect(page.getByLabel('Shareable request link')).toHaveCount(0);
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByRole('status')).toContainText('greater than zero');
  await page.goto('/app/requests' + fragment);
  await expect(page.getByRole('button', { name: 'Use request details' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('copy reports clipboard success and denial without stale success after editing', async ({ page }) => {
  await page.addInitScript(() => {
    window.__copiedRequest = '';
    window.__copyMode = 'success';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => {
        if (window.__copyMode === 'deny') throw Error('Denied');
        window.__copiedRequest = text;
        if (window.__copyMode === 'pending') await new Promise(resolve => { window.__finishCopy = resolve; });
      }
    } });
  });
  await page.goto('/app/requests');
  await page.getByLabel('Recipient public address').fill(recipient);
  await page.getByLabel('Exact amount in XLM').fill('1');
  await page.getByRole('button', { name: 'Create request link' }).click();
  const link = await page.getByLabel('Shareable request link').inputValue();
  await page.getByRole('button', { name: 'Copy request link' }).click();
  await expect(page.getByRole('status')).toHaveText('Request link copied.');
  expect(await page.evaluate(() => window.__copiedRequest)).toBe(link);
  await page.evaluate(() => { window.__copyMode = 'deny'; });
  await page.getByRole('button', { name: 'Copy request link' }).click();
  await expect(page.getByRole('status')).toContainText('Could not copy');
  await page.evaluate(() => { window.__copyMode = 'pending'; });
  await page.getByRole('button', { name: 'Copy request link' }).click();
  await page.getByLabel('Exact amount in XLM').fill('2');
  await page.evaluate(() => window.__finishCopy());
  await expect(page.getByRole('status')).toBeEmpty();
  await expect(page.getByLabel('Shareable request link')).toHaveCount(0);
});

// Issued-asset (version 2) requests (#72).
const issuer = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const otherIssuer = 'GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3';
const payerWithAsset = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const payerWithLookalike = 'GDMTVHLWJTHSUDMZVVMXXH6VJHA2ZV3HNG5LYNAZ6RTWB7GISM6PGTUV';
const issuedFragment = `#v=2&network=testnet&code=USDC&issuer=${issuer}&to=${recipient}&amount=25.5`;

async function payerWallet(page, address) {
  await page.addInitScript(({ address }) => {
    window.freighter = true;
    window.__feyoMockWallet = { address, connected: true };
    window.addEventListener('message', (event) => {
      const request = event.data;
      if (event.source !== window || request?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;
      const wallet = window.__feyoMockWallet;
      let response = {};
      if (request.type === 'REQUEST_ACCESS' || request.type === 'REQUEST_PUBLIC_KEY') response = { publicKey: wallet.connected ? wallet.address : '' };
      else if (request.type === 'REQUEST_CONNECTION_STATUS') response = { isConnected: wallet.connected };
      else if (request.type === 'REQUEST_ALLOWED_STATUS') response = { isAllowed: wallet.connected };
      else if (request.type === 'REQUEST_NETWORK_DETAILS') response = { networkDetails: { network: 'TESTNET', networkUrl: 'https://horizon-testnet.stellar.org', networkPassphrase: 'Test SDF Network ; September 2015' } };
      window.postMessage({ source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: request.messageId, ...response }, window.location.origin);
    });
  }, { address });
  const sent = [];
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/ledgers') return route.fulfill({ json: { _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: '5000000' }] } } });
    if (request.method() !== 'GET' || path.startsWith('/transactions')) { sent.push(`${request.method()} ${path}`); await route.abort(); return; }
    const account = path.split('/').pop();
    const issued = account === payerWithAsset ? [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '100.0000000' }]
      : account === payerWithLookalike ? [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: otherIssuer, balance: '100.0000000' }] : [];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ account_id: account, sequence: '1000', subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [...issued, { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0' }] }) });
  });
  return sent;
}

test('requester creates an issued-asset link that opens with the code and full issuer', async ({ page }) => {
  await page.route('https://horizon-testnet.stellar.org/**', route => route.fulfill({ status: 404, body: '{}' }));
  await page.goto('/app/requests');
  await page.getByLabel('Recipient public address').fill(recipient);
  await page.getByLabel('Issued asset').check();
  await page.getByLabel('Exact asset code').fill('USDC');
  await page.getByLabel('Full asset issuer address').fill(issuer.slice(0, -1));
  await page.getByLabel('Exact amount in the issued asset').fill('25.5');
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByRole('status')).toContainText('issuer');
  await expect(page.getByLabel('Shareable request link')).toHaveCount(0);
  await page.getByLabel('Full asset issuer address').fill(issuer);
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByLabel('Shareable request link')).toHaveValue(new RegExp(`/app/requests#v=2&network=testnet&code=USDC&issuer=${issuer}&to=${recipient}&amount=25.5$`));
  await page.getByRole('link', { name: 'Open request for review' }).click();
  const panel = page.locator('.request-panel[aria-labelledby="incoming-request-title"]');
  await expect(panel).toContainText('25.5 USDC · Issued asset');
  await expect(panel.locator('code', { hasText: issuer })).toHaveText(issuer);
  await expect(page.locator('.session-drafts')).toContainText('Session drafts (0)');
  await expect(page.locator('#amount')).toHaveValue('');
});

test('a wallet holding the exact asset gets it selected; opening the link alone never drafts or signs', async ({ page }) => {
  const sent = await payerWallet(page, payerWithAsset);
  await page.goto('/app/requests' + issuedFragment);
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.locator('.request-asset-status')).toHaveText(`The connected wallet holds USDC from this exact issuer.`);
  await expect(page.locator('.session-drafts')).toContainText('Session drafts (0)');
  await page.getByRole('button', { name: 'Use request details' }).click();
  await expect(page.locator('#asset')).toHaveValue(`issued:USDC:${issuer}`);
  await expect(page.locator('#amount')).toHaveValue('25.5');
  await expect(page.locator('.issuer-full code')).toHaveText(issuer);
  await expect(page.locator('.session-drafts')).toContainText('Session drafts (0)');
  expect(sent).toEqual([]);
});

test('same code from a different issuer is never selected and the payer is told why', async ({ page }) => {
  const sent = await payerWallet(page, payerWithLookalike);
  await page.goto('/app/requests' + issuedFragment);
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.locator('.request-asset-status')).toContainText('holds USDC from a different issuer. That is a different asset');
  await page.getByRole('button', { name: 'Use request details' }).click();
  await expect(page.locator('#asset')).toHaveValue(`issued:USDC:${issuer}`);
  await expect(page.locator('#asset option:checked')).toHaveText(/not in this wallet/);
  await page.getByRole('button', { name: /Create local draft/ }).click();
  await expect(page.locator('#draft [role="alert"]')).toContainText('not held by the connected wallet');
  await expect(page.locator('.session-drafts')).toContainText('Session drafts (0)');
  expect(sent).toEqual([]);
});

test('switching accounts with a request open rechecks the exact asset and never falls back to XLM', async ({ page }) => {
  await payerWallet(page, payerWithAsset);
  await page.goto('/app/requests' + issuedFragment);
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await page.getByRole('button', { name: 'Use request details' }).click();
  await expect(page.locator('#asset')).toHaveValue(`issued:USDC:${issuer}`);
  await expect(page.locator('#asset option:checked')).not.toHaveText(/not in this wallet/);

  await page.evaluate((address) => Object.assign(window.__feyoMockWallet, { address }), payerWithLookalike);
  await expect(page.getByTestId('wallet-public-address')).toHaveText(payerWithLookalike, { timeout: 10_000 });
  await expect(page.locator('.request-asset-status')).toContainText('from a different issuer');
  await expect(page.locator('#asset')).toHaveValue(`issued:USDC:${issuer}`);
  await expect(page.locator('#asset option:checked')).toHaveText(/not in this wallet/);

  await page.evaluate((address) => Object.assign(window.__feyoMockWallet, { address }), payerWithAsset);
  await expect(page.getByTestId('wallet-public-address')).toHaveText(payerWithAsset, { timeout: 10_000 });
  await expect(page.locator('.request-asset-status')).toHaveText('The connected wallet holds USDC from this exact issuer.');
  await expect(page.locator('#asset option:checked')).not.toHaveText(/not in this wallet/);
});

test('version 1 XLM links still open as before', async ({ page }) => {
  await page.goto('/app/requests' + fragment);
  await expect(page.locator('.request-panel')).toContainText('1.8700001 XLM · Native asset');
  await expect(page.locator('.request-asset-status')).toHaveCount(0);
});

test('expiring request updates by itself while open and stops filling the payment form', async ({ page }) => {
  const soonSeconds = Math.floor((Date.now() + 2_500) / 1000);
  const v3Soon = `#v=3&network=testnet&asset=XLM&to=${recipient}&amount=4.2&expires=${soonSeconds}`;
  await page.goto('/app/requests' + v3Soon);
  await expect(page.getByTestId('request-time-left')).toContainText(/left/);
  const useButton = page.getByRole('button', { name: 'Use request details' });
  await expect(useButton).toBeEnabled();

  await expect(page.locator('.request-expiry-alert')).toBeVisible({ timeout: 8_000 });
  await expect(useButton).toBeDisabled();
  await expect(page.getByTestId('request-time-left')).toContainText('Expired');
  await expect(page.locator('#recipient')).toHaveValue('');
  await expect(page.locator('#amount')).toHaveValue('');

  // Far-future links stay open without 32-bit timer overflow.
  const farFutureSeconds = Math.floor(Date.parse('2500-01-01T00:00:00.000Z') / 1000);
  await page.goto(`/app/requests#v=3&network=testnet&asset=XLM&to=${recipient}&amount=9&expires=${farFutureSeconds}`);
  await expect(page.getByTestId('request-time-left')).toContainText(/years left/);
  await expect(page.getByRole('button', { name: 'Use request details' })).toBeEnabled();
});

test('sent requests cover open, expired and closed states, QR, late matches and damaged storage', async ({ page }) => {
  const sender = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
  const lateTxHash = 'cc'.repeat(32);
  // Context-wide, so the tab opened below is mocked too.
  await page.context().route('https://horizon-testnet.stellar.org/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith('/payments')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          _embedded: {
            records: [
              {
                id: '501',
                paging_token: '501',
                transaction_hash: lateTxHash,
                transaction_successful: true,
                type: 'payment',
                from: sender,
                to: recipient,
                amount: '3.5000000',
                asset_type: 'native',
                created_at: '2099-01-01T00:00:00.000Z',
              },
            ],
          },
        }),
      });
      return;
    }
    await route.fulfill({ status: 404, body: '{}' });
  });

  await page.goto('/app/requests');
  await page.evaluate(() => {
    localStorage.setItem('feyo.testnet.sent-requests.v1', '{broken-json');
  });
  await page.reload();
  await expect(page.getByText(/damaged and could not be read/)).toBeVisible();

  // Damaged saved data does not stop creating a new open request.
  await page.getByLabel('Recipient public address').fill(recipient);
  await page.getByLabel('Exact amount in XLM').fill('12');
  await page.getByLabel('Expiry (optional)').selectOption('15m');
  await page.getByRole('button', { name: 'Create request link' }).click();
  await expect(page.getByLabel('Shareable request link')).toHaveValue(/#v=3&/);

  const items = page.getByTestId('sent-request-item');
  await expect(items).toHaveCount(1);
  await expect(items.first()).toHaveAttribute('data-status', 'open');
  await expect(items.first()).toContainText('12 XLM');

  // Toggle QR code on the open sent request.
  await items.first().getByRole('button', { name: 'Show QR code' }).click();
  await expect(items.first().getByRole('img', { name: /QR code for 12 XLM sent request/ })).toBeVisible();

  // Close the open request and verify persistence across reload.
  await items.first().getByRole('button', { name: 'Close request' }).click();
  await expect(items.first()).toHaveAttribute('data-status', 'closed');
  await page.reload();
  await expect(items.first()).toHaveAttribute('data-status', 'closed');

  // Seed an expired sent request alongside the closed one and check late payment matching.
  await page.evaluate((dest) => {
    const raw = localStorage.getItem('feyo.testnet.sent-requests.v1');
    const parsed = JSON.parse(raw);
    parsed.requests.push({
      id: 'expired-req-1',
      createdAt: '2026-12-20T10:00:00.000Z',
      request: {
        destination: dest,
        amount: '3.5',
        network: 'testnet',
        asset: 'XLM',
        expiresAt: '2026-12-20T11:00:00.000Z',
      },
    });
    localStorage.setItem('feyo.testnet.sent-requests.v1', JSON.stringify(parsed));
  }, recipient);
  // WebKit stops applying request mocks after a reload, so read the saved list in a fresh tab.
  const reopened = await page.context().newPage();
  await reopened.goto('/app/requests');

  const expiredItem = reopened.locator('[data-testid="sent-request-item"][data-status="expired"]');
  await expect(expiredItem).toHaveCount(1);
  await expect(expiredItem).toContainText('3.5 XLM');
  await expiredItem.getByRole('button', { name: 'Check matching payments' }).click();
  await expect(expiredItem).toContainText('Arrived after expiry (late match)');
  await expect(expiredItem).toContainText(lateTxHash);
});
