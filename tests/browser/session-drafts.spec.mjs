import { test, expect } from '@playwright/test';

// Session-only payment drafts (#24): multiple drafts, clear one / clear all,
// scoping to the connected account and network, keyboard and 390px layout.
const walletAddress = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const alternateWallet = 'GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3';
const recipientAddress = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const testnetPassphrase = 'Test SDF Network ; September 2015';

async function installMockFreighter(page) {
  await page.addInitScript(({ address, passphrase }) => {
    window.freighter = true;
    window.__feyoMockWallet = { address, network: 'TESTNET', passphrase, connected: true };
    window.__feyoWalletRequests = [];
    window.addEventListener('message', (event) => {
      const request = event.data;
      if (event.source !== window || request?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;
      window.__feyoWalletRequests.push(request.type);
      const wallet = window.__feyoMockWallet;
      let response = {};
      if (request.type === 'REQUEST_ACCESS' || request.type === 'REQUEST_PUBLIC_KEY') {
        response = { publicKey: wallet.connected ? wallet.address : '' };
      } else if (request.type === 'REQUEST_CONNECTION_STATUS') {
        response = { isConnected: wallet.connected };
      } else if (request.type === 'REQUEST_ALLOWED_STATUS') {
        response = { isAllowed: wallet.connected };
      } else if (request.type === 'REQUEST_NETWORK_DETAILS') {
        response = {
          networkDetails: {
            network: wallet.network,
            networkUrl: 'https://horizon-testnet.stellar.org',
            networkPassphrase: wallet.passphrase,
          },
        };
      }
      window.postMessage({
        source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE',
        messagedId: request.messageId,
        ...response,
      }, window.location.origin);
    });
  }, { address: walletAddress, passphrase: testnetPassphrase });
}

async function mockHorizon(page, { recipientStatus = 200 } = {}) {
  const submissions = [];
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' || path.startsWith('/transactions')) {
      submissions.push(`${request.method()} ${path}`);
      await route.abort();
      return;
    }
    if (path === '/fee_stats') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ last_ledger_base_fee: '100', fee_charged: { p70: '100' } }) });
      return;
    }
    const account = path.split('/').pop();
    if (account === recipientAddress && recipientStatus === 404) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Latest-Ledger': '123456' },
      body: JSON.stringify({ account_id: account, thresholds: { med_threshold: 1 }, signers: [{ key: account, type: "ed25519_public_key", weight: 1 }], sequence: '1000', balances: [{ asset_type: 'native', balance: '50.0000000' }] }),
    });
  });
  return submissions;
}

async function connect(page) {
  await page.goto('/app');
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(walletAddress);
}

async function createDraft(page, amount) {
  await page.getByLabel('Recipient G-address or muxed M-address').fill(recipientAddress);
  await page.locator('#amount').fill(amount);
  await page.getByRole('button', { name: /Create local draft/ }).click();
}

const drafts = (page) => page.getByTestId('session-draft');
const feedback = (page) => page.locator('.session-drafts-feedback');

test('two drafts are listed separately and clearing one keeps the other', async ({ page }) => {
  await installMockFreighter(page);
  const submissions = await mockHorizon(page);
  await connect(page);
  await createDraft(page, '1.8700001');
  await createDraft(page, '25');

  await expect(drafts(page)).toHaveCount(2);
  await expect(drafts(page).nth(0)).toContainText('1.8700001 XLM');
  await expect(drafts(page).nth(1)).toContainText('25 XLM');
  await expect(drafts(page).filter({ hasText: 'Local draft · Not sent' })).toHaveCount(2);
  const ids = await drafts(page).locator('dd code').filter({ hasText: /^pi_/ }).allTextContents();
  expect(new Set(ids).size).toBe(2);
  await expect(feedback(page)).toHaveText('25 XLM draft created and selected. 2 local drafts in this session.');

  await page.getByRole('button', { name: `Clear draft 25 XLM to ${recipientAddress}` }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Clear the 25 XLM draft? Other drafts are kept.');
  await page.getByRole('button', { name: 'Confirm clear', exact: true }).click();
  await expect(drafts(page)).toHaveCount(1);
  await expect(drafts(page).first()).toContainText('1.8700001 XLM');
  await expect(feedback(page)).toHaveText('25 XLM draft cleared. 1 local draft remaining.');

  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.getByRole('button', { name: 'Confirm clear all' }).click();
  await expect(drafts(page)).toHaveCount(0);
  await expect(page.locator('.session-drafts')).toContainText('No local drafts in this session.');

  await expect(page.locator('#draft')).not.toContainText(/\b(Submitted|Verified)\b/);
  expect(submissions).toEqual([]);
});

test('drafts are not shown after an account switch, a disconnect or a reload', async ({ page }) => {
  await installMockFreighter(page);
  await mockHorizon(page);
  await connect(page);
  await createDraft(page, '3');
  await expect(drafts(page)).toHaveCount(1);

  await page.evaluate((address) => Object.assign(window.__feyoMockWallet, { address }), alternateWallet);
  await expect(page.getByTestId('wallet-public-address')).toHaveText(alternateWallet, { timeout: 10_000 });
  await expect(drafts(page)).toHaveCount(0);

  await createDraft(page, '4');
  await expect(drafts(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(drafts(page)).toHaveCount(0);

  await connect(page);
  await createDraft(page, '5');
  await expect(drafts(page)).toHaveCount(1);
  await page.reload();
  await expect(drafts(page)).toHaveCount(0);
});

test('a network change clears the drafts', async ({ page }) => {
  await installMockFreighter(page);
  await mockHorizon(page);
  await connect(page);
  await createDraft(page, '6');
  await expect(drafts(page)).toHaveCount(1);

  await page.evaluate(() => Object.assign(window.__feyoMockWallet, { network: 'PUBLIC', passphrase: 'Public Global Stellar Network ; September 2015' }));
  await expect(drafts(page)).toHaveCount(0, { timeout: 10_000 });
});

test('drafts can be selected and cleared with the keyboard, and fit a 390px screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockFreighter(page);
  await mockHorizon(page);
  await connect(page);
  await createDraft(page, '1');
  await createDraft(page, '2');

  const selectFirst = page.getByRole('button', { name: `Select draft 1 XLM to ${recipientAddress}` });
  await selectFirst.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: `Selected draft 1 XLM to ${recipientAddress}` })).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: `Clear draft 1 XLM to ${recipientAddress}` })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Confirm clear', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(drafts(page)).toHaveCount(2);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  for (const box of await drafts(page).evaluateAll((items) => items.map((item) => item.getBoundingClientRect().right))) {
    expect(box).toBeLessThanOrEqual(390);
  }
});
