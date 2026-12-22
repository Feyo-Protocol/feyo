import { test, expect } from '@playwright/test';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { createDraft, installMockFreighter, mockHorizon, recipientAddress, testnetPassphrase } from './helpers/payment-fixtures.mjs';

async function setup(page, signer = Keypair.random()) {
  const source = signer.publicKey();
  await page.exposeFunction('__feyoSignXdr', (encoded) => {
    const tx = TransactionBuilder.fromXDR(encoded, testnetPassphrase);
    tx.sign(signer);
    return tx.toXDR();
  });
  await installMockFreighter(page, source);
  await mockHorizon(page);
  return source;
}

async function sign(page, source) {
  await createDraft(page, source);
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: 'Build unsigned preview' }).click();
  await preview.getByLabel('I reviewed the destination, exact amount, memo, fee and expiry.').check();
  await preview.getByRole('button', { name: 'Confirm review' }).click();
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; });
  await preview.getByRole('button', { name: 'Sign in Freighter' }).click();
  await expect(preview.getByRole('button', { name: 'Submit signed payment' })).toBeVisible();
  return preview;
}

async function ledger(page, source, state) {
  await page.route('https://horizon-testnet.stellar.org/transactions**', async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const envelope = new URLSearchParams(request.postData() ?? '').get('tx');
      state.posts.push(envelope);
      state.saved.push(await page.evaluate(source => JSON.parse(localStorage.getItem('feyo.testnet.payment-attempt.v1.' + source)), source));
      state.hash = Buffer.from(TransactionBuilder.fromXDR(envelope, testnetPassphrase).hash()).toString('hex');
      if (state.landOnPost) state.landed = true;
      if (state.abortFirst && state.posts.length === 1) return route.abort('timedout');
      return route.fulfill({ json: { hash: state.hash } });
    }
    state.lookups.push(new URL(request.url()).pathname);
    if (!state.landed) return route.fulfill({ status: 404, json: {} });
    if (new URL(request.url()).pathname.endsWith('/operations')) return route.fulfill({ json: { _embedded: { records: [
      { id: '987', transaction_hash: state.hash, transaction_successful: true, type: 'payment', source_account: source,
        from: source, to: recipientAddress, amount: '1.8700001', asset_type: 'native' },
    ] } } });
    return route.fulfill({ json: { hash: state.hash, ledger: 123456, successful: true, created_at: new Date().toISOString(), source_account: source, operation_count: 1 } });
  });
}

const fresh = () => ({ posts: [], saved: [], lookups: [], landed: false, hash: '' });

function expectSavedPosts(state) {
  expect(state.saved).toHaveLength(state.posts.length);
  for (const [index, envelope] of state.posts.entries()) {
    expect(state.saved[index]?.broadcastRequested).toBe(true);
    expect(envelope).toBe(state.saved[index]?.signedXdr);
  }
}

test('lost POST response reconciles one landed transaction', async ({ page }) => {
  const source = await setup(page);
  const state = { ...fresh(), abortFirst: true, landOnPost: true };
  await ledger(page, source, state);
  const view = await sign(page, source);
  await view.getByRole('button', { name: 'Submit signed payment' }).click();
  await expect(view).toContainText('Payment verified on Testnet');
  expect(state.posts).toHaveLength(1);
  expectSavedPosts(state);
  expect(state.lookups).toContain('/transactions/' + state.hash);
});

test('unseen failed submit retries the original envelope after reload', async ({ page }) => {
  const source = await setup(page);
  const state = { ...fresh(), abortFirst: true };
  await ledger(page, source, state);
  const view = await sign(page, source);
  await view.getByRole('button', { name: 'Submit signed payment' }).click();
  await expect(view.getByRole('button', { name: 'Retry same signed envelope' })).toBeEnabled();
  expect(state.posts).toHaveLength(1);
  expectSavedPosts(state);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(view).toContainText(state.hash);
  expect(await page.evaluate(() => window.__feyoSignRequests)).toEqual([]);
  state.landOnPost = true;
  await view.getByRole('button', { name: 'Retry same signed envelope' }).click();
  await expect(view).toContainText('Payment verified on Testnet');
  expect(state.posts).toEqual([state.posts[0], state.posts[0]]);
  expectSavedPosts(state);
  expect(await page.evaluate(() => window.__feyoSignRequests)).toEqual([]);
});

test('two tabs share one broadcast for the saved envelope', async ({ page, context }) => {
  const signer = Keypair.random();
  const source = await setup(page, signer);
  const sibling = await context.newPage();
  await setup(sibling, signer);
  const state = { ...fresh(), landOnPost: true };
  await ledger(page, source, state);
  await ledger(sibling, source, state);
  const view = await sign(page, source);
  await sibling.goto('/app', { waitUntil: 'networkidle' });
  await sibling.getByRole('button', { name: 'Connect Freighter' }).click();
  const buttons = [view, sibling.locator('.unsigned-preview')].map(panel => panel.getByRole('button', { name: 'Submit signed payment' }));
  await Promise.all(buttons.map(button => expect(button).toBeEnabled()));
  await Promise.all(buttons.map(button => button.click()));
  await expect.poll(() => state.lookups.filter(path => path.endsWith('/operations')).length).toBeGreaterThan(0);
  expect(state.posts).toHaveLength(1);
  expectSavedPosts(state);
  expect(await sibling.evaluate(() => window.__feyoSignRequests)).toEqual([]);
});

for (const change of ['account', 'network']) {
  test(`a wallet ${change} change blocks broadcast`, async ({ page }) => {
    const source = await setup(page);
    const state = fresh();
    await ledger(page, source, state);
    const view = await sign(page, source);
    await page.evaluate(({ change, other }) => {
      if (change === 'account') window.__feyoMockWallet.address = other;
      else window.__feyoMockWallet.passphrase = 'Public Global Stellar Network ; September 2015';
    }, { change, other: recipientAddress });
    await view.getByRole('button', { name: 'Submit signed payment' }).click();
    await expect(view).toContainText(/wallet account or network changed/i);
    expect(state.posts).toEqual([]);
  });
}

test('expired attempt clears only after a later ledger and two absent exact-hash reads', async ({ page }) => {
  const source = await setup(page);
  const state = fresh();
  await ledger(page, source, state);
  let latest = new Date(0).toISOString();
  await page.route('https://horizon-testnet.stellar.org/ledgers?**', route => route.fulfill({
    json: { _embedded: { records: [{ sequence: 123457, base_reserve_in_stroops: 5000000, closed_at: latest }] } },
  }));
  const view = await sign(page, source);
  const saved = await page.evaluate(source => JSON.parse(localStorage.getItem('feyo.testnet.payment-attempt.v1.' + source)), source);
  const later = new Date((Number(saved.maxTime) + 60) * 1000);
  await page.clock.setFixedTime(later);
  await view.getByRole('button', { name: 'Check exact hash' }).click();
  await expect(view).toContainText('No ledger record yet');
  await expect(view.getByRole('button', { name: 'Save to history and clear signed attempt' })).toHaveCount(0);
  state.lookups.length = 0;
  latest = later.toISOString();
  await view.getByRole('button', { name: 'Check exact hash' }).click();
  await expect(view).toContainText('Signed attempt expired without settlement');
  expect(state.lookups).toEqual(Array(2).fill('/transactions/' + saved.transactionHash));
  await view.getByRole('button', { name: 'Save to history and clear signed attempt' }).click();
  await expect(view).toContainText('Resolved payment facts were saved to this browser');
  await expect(view.getByRole('button', { name: 'Save to history and clear signed attempt' })).toHaveCount(0);
  await expect(view.getByRole('region', { name: 'Finished payments' })).toContainText(saved.transactionHash);
  expect(await page.evaluate(source => localStorage.getItem('feyo.testnet.payment-attempt.v1.' + source), source)).toBe(null);
  expect(state.posts).toEqual([]);
});

test('corrupted storage blocks signing and never posts', async ({ page }) => {
  const source = await setup(page);
  const state = fresh();
  await ledger(page, source, state);
  await page.addInitScript(source => localStorage.setItem('feyo.testnet.payment-attempt.v1.' + source, '{'), source);
  await createDraft(page, source);
  const view = page.locator('.unsigned-preview');
  await expect(view).toContainText('Stored attempt needs investigation');
  await expect(view.getByRole('button', { name: 'Submit signed payment' })).toHaveCount(0);
  await expect(view.getByRole('button', { name: 'Sign in Freighter' })).toHaveCount(0);
  expect(await page.evaluate(() => window.__feyoSignRequests)).toEqual([]);
  expect(state.posts).toEqual([]);
});
