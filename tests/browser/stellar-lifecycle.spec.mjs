import { test, expect } from '@playwright/test';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { installMockFreighter, createDraft, recipientAddress, issuerAddress, testnetPassphrase } from './helpers/payment-fixtures.mjs';

async function setup(page, options = {}) {
  const signer = Keypair.random();
  const source = signer.publicKey();
  const state = { posts: [], hash: '', signed: null, hashReads: 0, landed: false,
    landAfterReads: 1, destinationExists: true, trustline: false, trustBalance: '0',
    trustLiabilities: '0', limit: '1000.0000000', sequence: '1000', postMode: 'success', ...options };
  await page.exposeFunction('__feyoSignXdr', encoded => {
    const tx = TransactionBuilder.fromXDR(encoded, testnetPassphrase);
    tx.sign(signer);
    state.signed = tx;
    return tx.toXDR();
  });
  await installMockFreighter(page, source);
  await page.route('https://**/*', route => route.abort());
  const account = (address) => ({
    account_id: address, sequence: state.sequence, subentry_count: state.trustline ? 1 : 0,
    num_sponsoring: 0, num_sponsored: 0, data: {}, thresholds: { med_threshold: 1 },
    signers: [{ key: address, type: 'ed25519_public_key', weight: 1 }],
    balances: [{ asset_type: 'native', balance: '100', buying_liabilities: '0', selling_liabilities: '0' },
      ...(address === source && state.trustline ? [{ asset_type: 'credit_alphanum4',
        asset_code: 'TUSD', asset_issuer: issuerAddress, balance: state.trustBalance,
        limit: state.limit, buying_liabilities: state.trustLiabilities, selling_liabilities: '0', is_authorized: true }] : [])],
  });
  await page.route('https://horizon-testnet.stellar.org/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (path === '/fee_stats') return route.fulfill({ json: { last_ledger_base_fee: '100', fee_charged: { p70: '100' } } });
    if (path === '/ledgers') return route.fulfill({ json: { _embedded: { records: [
      { sequence: 123456, base_reserve_in_stroops: 10000000, closed_at: new Date().toISOString() },
    ] } } });
    if (path.startsWith('/accounts/')) {
      const address = path.split('/')[2];
      if (address === recipientAddress && !state.destinationExists) return route.fulfill({ status: 404, json: {} });
      return route.fulfill({ json: account(address) });
    }
    if (path === '/transactions' && req.method() === 'POST') {
      const encoded = new URLSearchParams(req.postData()).get('tx');
      const tx = TransactionBuilder.fromXDR(encoded, testnetPassphrase);
      state.posts.push(encoded);
      state.hash = Buffer.from(tx.hash()).toString('hex');
      const key = 'feyo.testnet.' + (tx.operations[0].type === 'changeTrust' ? 'trustline' : 'payment') + '-attempt.v1.' + source;
      const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
      expect(saved.broadcastRequested).toBe(true);
      expect(saved.signedXdr).toBe(encoded);
      if (state.postMode === 'lost') return route.abort('timedout');
      if (state.postMode === 'reject') return route.fulfill({ status: 400, json: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } });
      return route.fulfill({ json: { hash: state.hash } });
    }
    if (path.startsWith('/transactions/')) {
      if (!state.hash) return route.fulfill({ status: 404, json: {} });
      if (!path.endsWith('/operations')) {
        state.hashReads += 1;
        if (state.hashReads >= state.landAfterReads) {
          state.landed = true;
          state.sequence = '1001';
          const op = state.signed.operations[0];
          if (op.type === 'changeTrust') { state.trustline = op.limit !== '0.0000000' && op.limit !== '0'; state.limit = op.limit; }
        }
      }
      if (!state.landed) return route.fulfill({ status: 404, json: {} });
      if (path.endsWith('/operations')) {
        const op = state.signed.operations[0];
        const common = { id: '987', transaction_hash: state.hash, transaction_successful: true, source_account: source };
        const record = op.type === 'changeTrust'
          ? { ...common, type: 'change_trust', asset_type: 'credit_alphanum4', asset_code: op.line.getCode(), asset_issuer: op.line.getIssuer(), limit: op.limit }
          : op.type === 'createAccount'
            ? { ...common, type: 'create_account', funder: source, account: op.destination, starting_balance: op.startingBalance }
            : { ...common, type: 'payment', from: source, to: op.destination, amount: op.amount, asset_type: 'native' };
        return route.fulfill({ json: { _embedded: { records: [record] } } });
      }
      return route.fulfill({ json: { hash: state.hash, ledger: 123456, successful: true,
        created_at: new Date().toISOString(), source_account: source, operation_count: 1 } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  return { source, state };
}

async function connect(page, source) {
  await page.goto('/app', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(source);
}

async function signPayment(page, source, create = false) {
  await createDraft(page, source);
  if (create) {
    await page.getByTestId('create-account-option').check();
  }
  const view = page.locator('.unsigned-preview');
  await view.getByRole('button', { name: 'Build unsigned preview' }).click();
  await view.getByLabel(create ? 'I reviewed the new account this creates, the exact starting balance, fee and expiry.' : 'I reviewed the destination, exact amount, memo, fee and expiry.').check();
  if (create) {
    await expect(view.getByRole('button', { name: 'Confirm review' })).toBeDisabled();
    await view.getByTestId('create-account-confirmation').getByRole('checkbox').check();
  }
  await view.getByRole('button', { name: 'Confirm review' }).click();
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; });
  await view.getByRole('button', { name: 'Sign in Freighter' }).click();
  await expect(view.getByRole('button', { name: 'Submit signed payment' })).toBeVisible();
  return view;
}

async function buildTrustline(page, action = 'add') {
  const panel = page.getByTestId('trustline-panel');
  await panel.locator('#trustline-action').selectOption(action);
  await panel.locator('#trustline-code').fill('TUSD');
  await panel.locator('#trustline-issuer').fill(issuerAddress);
  if (action === 'add') await panel.locator('#trustline-limit').fill('1000');
  await panel.getByRole('button', { name: 'Build unsigned trustline' }).click();
  await expect(panel).toContainText(action === 'add' ? 'Adds a trustline' : 'Removes an empty trustline');
  await panel.getByLabel('I reviewed the exact code, full issuer, limit, fee and expiry.').check();
  await panel.getByRole('button', { name: 'Confirm review' }).click();
  return panel;
}

test('submission automatically follows the original hash after a 400 and sends exactly one POST', async ({ page }, info) => {
  const { source, state } = await setup(page, { postMode: 'reject', landAfterReads: 3 });
  const view = await signPayment(page, source);
  await view.getByRole('button', { name: 'Submit signed payment' }).click();
  await expect(view.getByTestId('submission-rejection-reason')).toContainText('tx_bad_seq');
  await expect(view.getByRole('button', { name: 'Stop tracking' })).toBeVisible();
  await expect(view).toContainText('Payment verified on Testnet', { timeout: 15000 });
  expect(state.posts).toHaveLength(1);
  expect(state.hashReads).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: info.outputPath('tracked-payment-fixture.png'), fullPage: true });
});

test('tracking stops and resumes without rebuilding or sending another envelope', async ({ page }) => {
  const { source, state } = await setup(page, { landAfterReads: Infinity });
  const view = await signPayment(page, source);
  await view.getByRole('button', { name: 'Submit signed payment' }).click();
  await view.getByRole('button', { name: 'Stop tracking' }).click();
  state.landAfterReads = state.hashReads + 1;
  await view.getByRole('button', { name: /Resume tracking|Track exact hash/ }).click();
  await expect(view).toContainText('Payment verified on Testnet');
  expect(state.posts).toHaveLength(1);
});

for (const action of ['add', 'remove']) {
  test('trustline ' + action + ' verifies real Horizon-shaped change_trust evidence after separate signing and submission', async ({ page }, info) => {
    const { source, state } = await setup(page, { trustline: action === 'remove' });
    await connect(page, source);
    const panel = await buildTrustline(page, action);
    expect(state.posts).toEqual([]);
    await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; });
    await panel.getByRole('button', { name: 'Sign in Freighter' }).click();
    await expect(panel.getByRole('button', { name: 'Submit signed changeTrust' })).toBeVisible();
    expect(state.posts).toEqual([]);
    await panel.getByRole('button', { name: 'Submit signed changeTrust' }).click();
    await expect(panel.getByTestId('trustline-attempt')).toContainText('Trustline change verified on Testnet');
    expect(state.posts).toHaveLength(1);
    await page.screenshot({ path: info.outputPath('trustline-' + action + '-fixture.png'), fullPage: true });
    await panel.getByRole('button', { name: 'Clear resolved trustline attempt' }).click();
    await expect(panel.getByTestId('trustline-attempt')).toHaveCount(0);
  });
}

test('trustline signature refusal sends no POST', async ({ page }) => {
  const { source, state } = await setup(page);
  await connect(page, source);
  const panel = await buildTrustline(page);
  await panel.getByRole('button', { name: 'Sign in Freighter' }).click();
  await expect(panel.getByRole('alert')).toContainText('declined');
  expect(state.posts).toEqual([]);
});

test('lost trustline POST response keeps the exact saved attempt and later verifies without resubmission', async ({ page }) => {
  const { source, state } = await setup(page, { postMode: 'lost', landAfterReads: Infinity });
  await connect(page, source);
  const panel = await buildTrustline(page);
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; });
  await panel.getByRole('button', { name: 'Sign in Freighter' }).click();
  await panel.getByRole('button', { name: 'Submit signed changeTrust' }).click();
  await expect.poll(() => state.posts.length).toBe(1);
  await expect(panel.getByRole('button', { name: 'Check exact hash' })).toBeEnabled();
  await expect(panel.getByTestId('trustline-attempt')).toContainText('result uncertain');
  state.landAfterReads = state.hashReads + 1;
  await panel.getByRole('button', { name: 'Check exact hash' }).click();
  await expect(panel.getByTestId('trustline-attempt')).toContainText('Trustline change verified on Testnet');
  expect(state.posts).toHaveLength(1);
});

test('account creation requires its own confirmation and verifies create_account rather than payment evidence', async ({ page }, info) => {
  const { source, state } = await setup(page, { destinationExists: false });
  // The current reserve fixture requires 2 XLM. Create a draft with that amount before preview.
  await createDraft(page, source);
  await page.locator('#amount').fill('2');
  await page.getByRole('button', { name: /Create local draft/ }).click();
  await page.getByTestId('create-account-option').check();
  const view = page.locator('.unsigned-preview');
  await view.getByRole('button', { name: 'Build unsigned preview' }).click();
  await expect(view).toContainText('Creates a new account with 2 XLM');
  await view.getByLabel('I reviewed the new account this creates, the exact starting balance, fee and expiry.').check();
  await expect(view.getByRole('button', { name: 'Confirm review' })).toBeDisabled();
  await view.getByTestId('create-account-confirmation').getByRole('checkbox').check();
  await view.getByRole('button', { name: 'Confirm review' }).click();
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; });
  await view.getByRole('button', { name: 'Sign in Freighter' }).click();
  expect(state.posts).toEqual([]);
  await view.getByRole('button', { name: 'Submit signed payment' }).click();
  await expect(view).toContainText('Account creation verified on Testnet');
  expect(state.posts).toHaveLength(1);
  await expect(view.getByTestId('verified-receipt')).toContainText('Creates a new account');
  await expect(view.getByRole('button', { name: 'Copy receipt link' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('created-account-fixture.png'), fullPage: true });
});

test('account creation refuses a newly existing destination without a POST', async ({ page }) => {
  const { source, state } = await setup(page, { destinationExists: false });
  await createDraft(page, source);
  await page.locator('#amount').fill('2');
  await page.getByRole('button', { name: /Create local draft/ }).click();
  await page.getByTestId('create-account-option').check();
  const view = page.locator('.unsigned-preview');
  await view.getByRole('button', { name: 'Build unsigned preview' }).click();
  await view.getByLabel('I reviewed the new account this creates, the exact starting balance, fee and expiry.').check();
  await view.getByTestId('create-account-confirmation').getByRole('checkbox').check();
  await view.getByRole('button', { name: 'Confirm review' }).click();
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; });
  await view.getByRole('button', { name: 'Sign in Freighter' }).click();
  await expect(view.getByRole('button', { name: 'Submit signed payment' })).toBeVisible();
  state.destinationExists = true;
  await view.getByRole('button', { name: 'Submit signed payment' }).click();
  await expect(view).toContainText('No POST was sent');
  expect(state.posts).toEqual([]);
});

test('federation is explicit and requires acceptance of the exact returned account', async ({ page }, info) => {
  const { source } = await setup(page);
  const lookups = [];
  await page.route('https://example.com/**', async route => {
    const url = new URL(route.request().url());
    lookups.push(url);
    if (url.pathname.endsWith('stellar.toml')) return route.fulfill({ contentType: 'text/plain', body: 'FEDERATION_SERVER = "https://example.com/federation"\n' });
    expect(url.searchParams.get('q')).toBe('alice*example.com');
    return route.fulfill({ json: { stellar_address: 'alice*example.com', account_id: recipientAddress } });
  });
  await connect(page, source);
  await page.locator('#recipient').fill('alice*example.com');
  expect(lookups).toEqual([]);
  await page.getByTestId('resolve-federation').click();
  await expect(page.getByTestId('federation-resolved-address')).toHaveText(recipientAddress);
  await expect(page.locator('#recipient')).toHaveValue('alice*example.com');
  await page.screenshot({ path: info.outputPath('federation-acceptance-fixture.png'), fullPage: true });
  await page.getByTestId('accept-federation').click();
  await expect(page.locator('#recipient')).toHaveValue(recipientAddress);
});

test('federation not-found and late answers never replace an edited recipient', async ({ page }) => {
  const { source } = await setup(page);
  let release;
  let waiting = false;
  let late = false;
  await page.route('https://example.com/**', async route => {
    if (new URL(route.request().url()).pathname.endsWith('stellar.toml')) return route.fulfill({ contentType: 'text/plain', body: 'FEDERATION_SERVER = "https://example.com/federation"\n' });
    if (!late) return route.fulfill({ status: 404, json: {} });
    waiting = true;
    await new Promise(resolve => { release = resolve; });
    await route.fulfill({ json: { stellar_address: 'alice*example.com', account_id: recipientAddress } }).catch(() => {});
  });
  await connect(page, source);
  await page.locator('#recipient').fill('alice*example.com');
  await page.getByTestId('resolve-federation').click();
  await expect(page.getByTestId('federation-result')).toContainText('no record');
  late = true;
  await page.getByTestId('resolve-federation').click();
  await expect.poll(() => waiting).toBe(true);
  await page.locator('#recipient').fill(source);
  release();
  await expect(page.locator('#recipient')).toHaveValue(source);
  await expect(page.getByTestId('federation-resolved-address')).toHaveCount(0);
});
