import { expect, test } from '@playwright/test';
import { Keypair, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { installMockFreighter } from './helpers/freighter.mjs';
const passphrase = 'Test SDF Network ; September 2015';
const base = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const other = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const id = '18446744073709551615';
const muxed = StrKey.encodeMed25519PublicKey(Buffer.concat([StrKey.decodeEd25519PublicKey(base), Buffer.from('ffffffffffffffff', 'hex')]));
const csv = `recipient,amount,asset\n${muxed},1,XLM\n${other},2,XLM\n${muxed},3,XLM`;
async function fixture(page, { loseResponse = false, baseOnly = false } = {}) {
  const signer = Keypair.random(), address = signer.publicKey();
  const state = { posts: [], signatures: 0, accepted: null };
  await page.exposeFunction('__feyoSignXdr', unsigned => {
    state.signatures++;
    const tx = TransactionBuilder.fromXDR(unsigned, passphrase); tx.sign(signer); return tx.toXDR();
  });
  await installMockFreighter(page, address);
  await page.addInitScript(() => { window.__feyoMockWallet.signing = 'approve'; });
  await page.route('https://horizon-testnet.stellar.org/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const send = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() === 'POST') {
      const signed = new URLSearchParams(request.postData()).get('tx');
      state.posts.push(signed); state.accepted = TransactionBuilder.fromXDR(signed, passphrase);
      return loseResponse ? route.abort() : send({ hash: Buffer.from(state.accepted.hash()).toString('hex') });
    }
    if (path === '/fee_stats') return send({ last_ledger_base_fee: '100', fee_charged: { p70: '100' } });
    if (path === '/ledgers') return send({ _embedded: { records: [{ sequence: 99, base_reserve_in_stroops: 5000000, closed_at: new Date().toISOString() }] } });
    if (path.startsWith('/transactions/')) {
      const tx = state.accepted, hash = tx && Buffer.from(tx.hash()).toString('hex');
      if (!tx || !path.includes(hash)) return send({}, 404);
      if (path.endsWith('/operations')) return send({ _embedded: { records: tx.operations.map((op, i) => ({
        id: String(900 + i), transaction_hash: hash, transaction_successful: true, source_account: address,
        type: 'payment', from: address, to: op.destination === muxed ? base : op.destination,
        ...(op.destination === muxed && !baseOnly ? { to_muxed: muxed, to_muxed_id: id } : {}), amount: op.amount, asset_type: 'native',
      })) } });
      return send({ hash, ledger: 99, successful: true, created_at: new Date().toISOString(), source_account: address, operation_count: tx.operations.length });
    }
    const account = path.split('/').pop();
    return send({ account_id: account, sequence: '100', subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, data: {}, thresholds: { med_threshold: 1 }, signers: [{ key: account, type: 'ed25519_public_key', weight: 1 }], balances: [{ asset_type: 'native', balance: '100', selling_liabilities: '0' }] });
  });
  return { state, address };
}
async function connect(page, address, path = '/app/batch') {
  await page.goto(path);
  await page.getByRole('button', { name: 'Connect Freighter', exact: true }).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(address);
}
async function reviewBatch(page) {
  await page.locator('#batch-file').setInputFiles({ name: 'team.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByRole('button', { name: 'Validate and build preview' }).click();
  await expect(page.getByRole('table', { name: /Decoded transaction/ })).toBeVisible();
  await expect(page.getByText('Duplicate of row 2', { exact: true })).toBeVisible();
  await page.getByLabel('I reviewed every decoded destination, amount, asset, duplicate and total.').check();
}

test('three rows: review, one signature, saved reload, separate submit, lost response and per-row receipts', async ({ page }) => {
  const { state, address } = await fixture(page, { loseResponse: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await connect(page, address); await reviewBatch(page);
  await page.getByRole('button', { name: 'Sign once and save batch' }).click();
  await expect(page.getByRole('button', { name: 'Submit saved batch', exact: true })).toBeVisible();
  expect(state.posts).toHaveLength(0); expect(state.signatures).toBe(1);
  await connect(page, address);
  await expect(page.getByRole('table', { name: 'Saved signed transaction rows' })).toBeVisible();
  await page.getByRole('button', { name: 'Check exact hash', exact: true }).click();
  await expect(page.getByText(/original signed batch remains saved/)).toBeVisible(); expect(state.posts).toHaveLength(0);
  await page.getByRole('button', { name: 'Submit saved batch', exact: true }).click();
  await expect(page.getByTestId('verified-receipt')).toHaveCount(3);
  expect(state.posts).toHaveLength(1); expect(state.signatures).toBe(1);
  await expect(page.getByTestId('verified-receipt').first()).toContainText(muxed);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('declined signature never submits; another-tab classic attempt invalidates the review', async ({ page }) => {
  const { state, address } = await fixture(page);
  await connect(page, address); await reviewBatch(page);
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'reject'; });
  await page.getByRole('button', { name: 'Sign once and save batch' }).click();
  await expect(page.getByText('Signing was declined in Freighter.', { exact: true })).toBeVisible();
  expect(state.posts).toHaveLength(0);
  await page.evaluate(address => {
    const key = 'feyo.testnet.payment-attempt.v1.' + address;
    localStorage.setItem(key, 'unresolved'); window.dispatchEvent(new StorageEvent('storage', { key }));
  }, address);
  await expect(page.getByRole('button', { name: 'Validate and build preview' })).toBeDisabled();
  await expect(page.getByText(/unresolved payment or claim blocks/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign once and save batch' })).toHaveCount(0);
});

for (const baseOnly of [false, true]) test(`muxed single payment draft, review and ${baseOnly ? 'base-only mismatch' : 'full receipt'}`, async ({ page }) => {
  const { state, address } = await fixture(page, { baseOnly });
  await page.setViewportSize({ width: 390, height: 844 });
  await connect(page, address, '/app');
  await page.getByLabel('Recipient G-address or muxed M-address').fill(muxed);
  await expect(page.getByText(/If you were also given a memo/)).toBeVisible();
  await page.locator('#amount').fill('1');
  await page.getByRole('button', { name: /Create local draft/ }).click();
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await expect(preview).toContainText(muxed); await expect(preview).toContainText(base); await expect(preview).toContainText(id);
  await preview.getByLabel('I reviewed the destination, exact amount, memo, fee and expiry.').check();
  await preview.getByRole('button', { name: 'Confirm review' }).click();
  await preview.getByRole('button', { name: 'Sign in Freighter' }).click();
  await expect(preview.getByRole('button', { name: 'Submit signed payment' })).toBeVisible();
  expect(state.posts).toHaveLength(0);
  await preview.getByRole('button', { name: 'Submit signed payment' }).click();
  if (baseOnly) { await expect(preview).toContainText(/does not match|mismatch/i); await expect(page.getByTestId('verified-receipt')).toHaveCount(0); }
  else { await expect(page.getByTestId('verified-receipt')).toHaveCount(1); await expect(page.getByTestId('verified-receipt')).toContainText(muxed); }
  expect(state.posts).toHaveLength(1);
});

test('mismatched batch evidence retains the attempt and disables replacement and clearing', async ({ page }) => {
  const { state, address } = await fixture(page, { baseOnly: true });
  await connect(page, address); await reviewBatch(page);
  await page.getByRole('button', { name: 'Sign once and save batch' }).click();
  await page.getByRole('button', { name: 'Submit saved batch', exact: true }).click();
  await expect(page.getByText(/A ledger mismatch needs investigation/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save to history and clear signed attempt' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry identical signed batch' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Validate and build preview' })).toBeDisabled();
  expect(state.posts).toHaveLength(1);
});

test('cancelling a pending wallet prompt ignores its late signature', async ({ page }) => {
  const { state, address } = await fixture(page);
  await connect(page, address); await reviewBatch(page);
  await page.evaluate(() => {
    const sign = window.__feyoSignXdr;
    window.__feyoSignXdr = unsigned => new Promise(resolve => { window.__feyoReleaseSign = async () => resolve(await sign(unsigned)); });
  });
  await page.getByRole('button', { name: 'Sign once and save batch' }).click();
  await expect.poll(() => page.evaluate(() => typeof window.__feyoReleaseSign)).toBe('function');
  await page.getByRole('button', { name: 'Stop waiting' }).click();
  await page.evaluate(() => window.__feyoReleaseSign());
  await expect(page.getByText(/Stopped waiting/)).toBeVisible();
  expect(state.posts).toHaveLength(0);
  expect(await page.evaluate(address => localStorage.getItem('feyo.testnet.payment-attempt.v4.' + address), address)).toBeNull();
  await expect(page.getByRole('button', { name: 'Submit saved batch', exact: true })).toHaveCount(0);
});

test('wallet account change discards a batch review and ignores a late signature', async ({ page }) => {
  const { state, address } = await fixture(page);
  await connect(page, address); await reviewBatch(page);
  await page.evaluate(() => {
    const sign = window.__feyoSignXdr;
    window.__feyoSignXdr = unsigned => new Promise(resolve => { window.__feyoReleaseSign = async () => resolve(await sign(unsigned)); });
  });
  await page.getByRole('button', { name: 'Sign once and save batch' }).click();
  await expect.poll(() => page.evaluate(() => typeof window.__feyoReleaseSign)).toBe('function');
  await page.evaluate(other => { window.__feyoMockWallet.address = other; }, other);
  await expect(page.getByTestId('wallet-public-address')).toHaveText(other, { timeout: 10_000 });
  await page.evaluate(() => window.__feyoReleaseSign());
  await expect(page.locator('#batch-csv')).toHaveValue('');
  expect(await page.evaluate(address => localStorage.getItem('feyo.testnet.payment-attempt.v4.' + address), address)).toBeNull();
  expect(state.posts).toHaveLength(0);
});
