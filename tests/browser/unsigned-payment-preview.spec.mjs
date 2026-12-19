import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { Keypair, TransactionBuilder, xdr } from '@stellar/stellar-sdk';

const walletAddress = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const alternateWallet = 'GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3';
const recipientAddress = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const issuerAddress = 'GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD';
const testnetPassphrase = 'Test SDF Network ; September 2015';

async function installMockFreighter(page, address = walletAddress) {
  await page.addInitScript(({ address, passphrase }) => {
    window.freighter = true;
    window.__feyoMockWallet = { address, network: 'TESTNET', passphrase, connected: true, signing: 'reject' };
    window.__feyoWalletRequests = [];
    window.__feyoSignRequests = [];
    window.addEventListener('message', async (event) => {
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
      } else if (request.type === 'SUBMIT_TRANSACTION') {
        window.__feyoSignRequests.push({ accountToSign: request.accountToSign, networkPassphrase: request.networkPassphrase });
        response = wallet.signing === 'approve'
          ? { signedTransaction: await window.__feyoSignXdr(request.transactionXdr), signerAddress: wallet.address }
          : { apiError: { code: -4, message: 'The user rejected this request.' } };
      }
      window.postMessage({
        source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE',
        messagedId: request.messageId,
        ...response,
      }, window.location.origin);
    });
  }, { address, passphrase: testnetPassphrase });
}

async function mockHorizon(page, { recipientStatus = 200, threshold = 1 } = {}) {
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
      body: JSON.stringify({ account_id: account, thresholds: { med_threshold: threshold }, signers: [{ key: account, type: "ed25519_public_key", weight: 1 }], sequence: '1000', balances: [{ asset_type: 'native', balance: '50.0000000' }] }),
    });
  });
  return submissions;
}

async function createDraft(page, address = walletAddress, destination = recipientAddress) {
  await page.goto('/app');
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(address);
  await page.getByLabel('Recipient G-address or muxed M-address').fill(destination);
  await page.locator('#amount').fill('1.8700001');
  await page.getByRole('button', { name: /Create local draft/ }).click();
}

test('builds an unsigned XLM preview, requires explicit review and never signs or submits', async ({ page }) => {
  await installMockFreighter(page);
  const submissions = await mockHorizon(page);
  await createDraft(page);

  const preview = page.locator('.unsigned-preview');
  await expect(preview.getByTestId('unsigned-preview-badge')).toHaveText('Not signed · Not submitted');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();

  await expect(preview).toContainText('Unsigned payment of 1.8700001 XLM');
  await expect(preview).toContainText('18700001 stroops');
  await expect(preview).toContainText(recipientAddress);
  await expect(preview).toContainText(walletAddress);
  await expect(preview).toContainText('1001');
  await expect(preview).toContainText('0.00001 XLM');

  const confirm = preview.getByRole('button', { name: 'Confirm review' });
  await expect(confirm).toBeDisabled();
  await preview.getByLabel('I reviewed the destination, exact amount, fee and expiry.').check();
  await confirm.click();
  await expect(preview).toContainText('Reviewed · Not signed · Not submitted');
  await expect(preview.getByRole('button', { name: 'Sign in Freighter' })).toBeVisible();
  await expect(preview).not.toContainText('Verified');

  const walletRequests = await page.evaluate(() => window.__feyoWalletRequests);
  expect(walletRequests.filter((type) => /SIGN/i.test(type))).toEqual([]);
  expect(submissions).toEqual([]);
});

test('issued-asset review shows the exact issuer and blocks a missing recipient trustline', async ({ page }) => {
  await installMockFreighter(page);
  let recipientReady = false;
  const submissions = [];
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' || path.startsWith('/transactions')) {
      submissions.push(`${request.method()} ${path}`);
      await route.abort();
      return;
    }
    if (path === '/fee_stats') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ last_ledger_base_fee: '100', fee_charged: { p70: '100' } }) });
    const account = path.split('/').pop();
    const balances = account === walletAddress ? [
      { asset_type: 'native', balance: '100' },
      { asset_type: 'credit_alphanum4', asset_code: 'TUSD', asset_issuer: issuerAddress, balance: '5', limit: '100', is_authorized: true },
    ] : recipientReady ? [
      { asset_type: 'credit_alphanum4', asset_code: 'TUSD', asset_issuer: issuerAddress, balance: '0', limit: '100', is_authorized: true },
    ] : [];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ account_id: account, thresholds: { med_threshold: 1 }, signers: [{ key: account, type: "ed25519_public_key", weight: 1 }], sequence: '1000', data: {}, balances }) });
  });
  await page.goto('/app');
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.locator('#asset option')).toHaveCount(2);
  await page.locator('#asset').selectOption({ index: 1 });
  await page.getByLabel('Recipient G-address or muxed M-address').fill(recipientAddress);
  await page.locator('#amount').fill('1.25');
  await page.getByRole('button', { name: /Create local draft/ }).click();
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await expect(preview).toContainText('Both accounts must have exactly one trustline');
  recipientReady = true;
  await preview.getByRole('button', { name: /Rebuild with fresh data/ }).click();
  await expect(preview).toContainText('Unsigned payment of 1.25 TUSD');
  await expect(preview).toContainText(issuerAddress);
  await preview.getByLabel('I reviewed the destination, exact asset and issuer, amount, fee and expiry.').check();
  await preview.getByRole('button', { name: 'Confirm review' }).click();
  await expect(preview.getByRole('button', { name: 'Sign in Freighter' })).toBeVisible();
  expect(submissions).toEqual([]);
});

test('copies exactly the unsigned preview XDR with accessible confirmation', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await installMockFreighter(page);
  const submissions = await mockHorizon(page);
  await createDraft(page);
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await preview.getByText('Unsigned transaction XDR').click();

  const xdr = await preview.getByTestId('unsigned-preview-xdr').textContent();
  await preview.getByRole('button', { name: 'Copy XDR' }).click();

  await expect(preview.getByTestId('copy-xdr-feedback')).toHaveText('Unsigned XDR copied to clipboard.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(xdr);
  await expect(preview.getByTestId('unsigned-preview-badge')).toHaveText('Not signed · Not submitted');
  expect(submissions).toEqual([]);
});

test('reports denied and unavailable clipboard access without claiming a copy', async ({ page }) => {
  await installMockFreighter(page);
  await mockHorizon(page);
  await createDraft(page);
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await preview.getByText('Unsigned transaction XDR').click();

  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) },
  }));
  await preview.getByRole('button', { name: 'Copy XDR' }).click();
  await expect(preview.getByTestId('copy-xdr-feedback')).toHaveText(/Could not copy the unsigned XDR/);

  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
  await preview.getByRole('button', { name: 'Copy XDR' }).click();
  await expect(preview.getByTestId('copy-xdr-feedback')).toHaveText(/Clipboard is unavailable/);
});

test('signs only after a separate click, validates the returned envelope and never submits', async ({ page }) => {
  const signer = Keypair.random();
  const address = signer.publicKey();
  await page.exposeFunction('__feyoSignXdr', (xdr) => {
    const tx = TransactionBuilder.fromXDR(xdr, testnetPassphrase);
    tx.sign(signer);
    return tx.toXDR();
  });
  await installMockFreighter(page, address);
  const submissions = await mockHorizon(page);
  await createDraft(page, address);
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await preview.getByLabel('I reviewed the destination, exact amount, fee and expiry.').check();
  await preview.getByRole('button', { name: 'Confirm review' }).click();
  expect(await page.evaluate(() => window.__feyoSignRequests)).toEqual([]);
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; });
  await preview.getByRole('button', { name: 'Sign in Freighter' }).click();
  await expect(preview.getByTestId('unsigned-preview-badge')).toHaveText('Signed · Not submitted');
  await expect(preview).toContainText('saved locally for deliberate submission and exact-hash recovery');
  expect(await page.evaluate(() => window.__feyoSignRequests)).toEqual([{ accountToSign: address, networkPassphrase: testnetPassphrase }]);
  expect(submissions).toEqual([]);
});

for (const fromRequest of [false, true]) {
test(`submits only after a separate click and verifies the exact payment from ledger evidence${fromRequest ? ' from a shared request' : ''}`, async ({ page }) => {
  const signer = Keypair.random();
  const address = signer.publicKey();
  await page.exposeFunction('__feyoSignXdr', (xdr) => {
    const tx = TransactionBuilder.fromXDR(xdr, testnetPassphrase);
    tx.sign(signer);
    return tx.toXDR();
  });
  await installMockFreighter(page, address);
  await mockHorizon(page);
  let landed = false;
  let hash = '';
  const submitted = [];
  await page.route('https://horizon-testnet.stellar.org/transactions**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST') {
      const xdr = new URLSearchParams(request.postData() ?? '').get('tx');
      submitted.push(xdr);
      const tx = TransactionBuilder.fromXDR(xdr, testnetPassphrase);
      hash = Buffer.from(tx.hash()).toString('hex');
      landed = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ hash }) });
      return;
    }
    if (!landed) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      return;
    }
    if (url.pathname.endsWith('/operations')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ _embedded: { records: [{ id: '987', transaction_hash: hash, transaction_successful: true, type: 'payment', source_account: address, from: address, to: recipientAddress, amount: '1.8700001', asset_type: 'native' }] } }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ hash, ledger: 123456, successful: true, created_at: new Date().toISOString(), source_account: address, operation_count: 1 }) });
  });
  if (fromRequest) {
    await page.goto(`/app/requests#v=1&network=testnet&asset=XLM&to=${recipientAddress}&amount=1.8700001`);
    await expect(page.locator('#recipient')).toHaveValue('');
    await page.getByRole('button', { name: 'Use request details' }).click();
    await page.getByRole('button', { name: 'Connect Freighter' }).click();
    await expect(page.getByTestId('wallet-public-address')).toHaveText(address);
    await page.getByRole('button', { name: /Create local draft/ }).click();
  } else {
    await createDraft(page, address);
  }
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await preview.getByLabel('I reviewed the destination, exact amount, fee and expiry.').check();
  await preview.getByRole('button', { name: 'Confirm review' }).click();
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; });
  await preview.getByRole('button', { name: 'Sign in Freighter' }).click();
  await expect(preview.getByRole('button', { name: 'Submit signed payment' })).toBeVisible();
  await expect(preview.getByTestId('verified-receipt')).toHaveCount(0);
  expect(submitted).toEqual([]);
  await expect(page.getByRole('region', {name:'Getting started'})).toContainText('Review and sign — Done');
  await expect(page.getByRole('region', {name:'Getting started'})).toContainText('Verify — Not complete');
  await preview.getByRole('button', { name: 'Submit signed payment' }).click();
  await expect(preview).toContainText('Payment verified on Testnet');
  await expect(page.getByRole('region', {name:'Getting started'})).toContainText('Verify — Done');
  await expect(preview.getByTestId('verified-receipt')).toContainText('1.8700001 XLM');
  expect(submitted).toHaveLength(1);
  await page.reload();
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.locator('.unsigned-preview')).toContainText(hash);
  await page.locator('.unsigned-preview').getByRole('button', { name: 'Check exact hash' }).click();
  await expect(page.locator('.unsigned-preview')).toContainText('Payment verified on Testnet');
  await expect(page.locator('.unsigned-preview').getByTestId('verified-receipt')).toBeVisible();
  expect(submitted).toHaveLength(1);
  await page.evaluate((source) => window.dispatchEvent(new StorageEvent('storage', {
    key: `feyo.testnet.payment-attempt.v1.${source}`,
  })), address);
  await expect(page.locator('.unsigned-preview').getByTestId('verified-receipt')).toHaveCount(0);
  await expect(page.locator('.unsigned-preview').getByRole('button', { name: 'Check exact hash' })).toBeVisible();
});
}

test('a declined Freighter signing prompt stays reviewed and never claims submission', async ({ page }) => {
  await installMockFreighter(page);
  const submissions = await mockHorizon(page);
  await createDraft(page);
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await preview.getByLabel('I reviewed the destination, exact amount, fee and expiry.').check();
  await preview.getByRole('button', { name: 'Confirm review' }).click();
  await preview.getByRole('button', { name: 'Sign in Freighter' }).click();
  await expect(preview.getByRole('alert')).toContainText('declined in Freighter');
  await expect(preview.getByTestId('unsigned-preview-badge')).toHaveText('Not signed · Not submitted');
  expect(submissions).toEqual([]);
});

test('unfunded destination fails closed with an understandable message', async ({ page }) => {
  await installMockFreighter(page);
  await mockHorizon(page, { recipientStatus: 404 });
  await createDraft(page);

  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await expect(preview).toContainText('Preview not built');
  await expect(preview).toContainText('destination account does not exist on Stellar Testnet');
  await expect(preview.getByTestId('unsigned-preview-xdr')).toHaveCount(0);
});

test('changing the wallet account discards a built preview', async ({ page }) => {
  await installMockFreighter(page);
  await mockHorizon(page);
  await createDraft(page);

  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await expect(preview).toContainText('Unsigned payment of 1.8700001 XLM');

  await page.evaluate((address) => Object.assign(window.__feyoMockWallet, { address }), alternateWallet);
  await expect(page.getByTestId('wallet-public-address')).toHaveText(alternateWallet, { timeout: 10_000 });
  // The account switch also clears the previous account's session drafts (#24),
  // so the built preview is gone from the page entirely.
  await expect(page.getByText('Unsigned payment of 1.8700001 XLM')).toHaveCount(0);
});

test('without a connected wallet the preview explains what is required', async ({ page }) => {
  await page.goto('/app');
  await page.getByLabel('Recipient G-address or muxed M-address').fill(recipientAddress);
  await page.locator('#amount').fill('2');
  await page.getByRole('button', { name: /Create local draft/ }).click();
  const preview = page.locator('.unsigned-preview');
  await expect(preview).toContainText('Connect a Stellar Testnet wallet');
  await expect(preview.getByRole('button', { name: /Build unsigned preview/ })).toHaveCount(0);
});

test('insufficient own key weight stops preview before wallet approval', async ({ page }) => {
  await installMockFreighter(page);
  await mockHorizon(page, { threshold: 2 });
  await createDraft(page);
  await page.getByRole('button', { name: /Build unsigned preview/ }).click();
  await expect(page.locator('.unsigned-preview')).toContainText('more signatures than Feyo can collect');
  expect(await page.evaluate(() => window.__feyoSignRequests)).toEqual([]);
});


test('switching wallets clears the draft and preview even for the same Testnet address', async ({ page }) => {
  await installMockFreighter(page);
  await mockHorizon(page);
  await page.addInitScript(({address, passphrase}) => {
    window.scopuly = {
      isScopuly: true,
      requestAccess: async () => ({address}),
      getAddress: async () => ({address}),
      getNetwork: async () => ({network:'TESTNET', networkPassphrase:passphrase}),
      signTransaction: async () => ({error:{code:-4,message:'declined'}}),
    };
  }, {address:walletAddress, passphrase:testnetPassphrase});
  await createDraft(page);
  await page.getByRole('button', { name: /Build unsigned preview/ }).click();
  await expect(page.getByText('Unsigned payment of 1.8700001 XLM')).toBeVisible();
  const selector = page.getByLabel('Wallet provider');
  await selector.selectOption('Scopuly');
  await expect(page.locator('.session-drafts')).toContainText('Session drafts (0)');
  await expect(page.getByText('Unsigned payment of 1.8700001 XLM')).toHaveCount(0);
  await page.getByRole('button',{name:'Connect Scopuly'}).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(walletAddress);
  await page.getByRole('button',{name:'Disconnect',exact:true}).click();
  await expect(page.getByRole('button',{name:'Connect Scopuly'})).toBeVisible();
  await selector.selectOption('Freighter');
  await expect(page.getByRole('button',{name:'Connect Freighter'})).toBeVisible();
});

test('Horizon outage shows RPC native balance, recipient and reviewed preview', async ({ page }) => {
  await installMockFreighter(page);
  await page.route('https://horizon-testnet.stellar.org/**', route => route.fulfill({ status: 503, json: {} }));
  await page.route('https://soroban-testnet.stellar.org/**', route => {
    const request = route.request().postDataJSON();
    if (request.method === 'getFeeStats') return route.fulfill({ json: {
      jsonrpc: '2.0', id: 1, result: { latestLedger: 123456, inclusionFee: { p70: '100' } }
    } });
    const entries = request.params.keys.flatMap(encoded => {
      const key = xdr.LedgerKey.fromXDR(encoded, 'base64');
      if (key.type !== 'account') return [];
      const entry = xdr.LedgerEntryData.account(new xdr.AccountEntry({
        accountId: key.value.accountId, balance: BigInt(500000000), seqNum: BigInt(1000), numSubEntries: 0,
        inflationDest: null, flags: 0, homeDomain: "", thresholds: Uint8Array.of(1, 1, 1, 1), signers: [], ext: xdr.AccountEntryExt.v0(),
      }));
      return [{ key: encoded, xdr: entry.toXDR('base64'), lastModifiedLedgerSeq: 123455 }];
    });
    return route.fulfill({ json: { jsonrpc: '2.0', id: 1, result: { latestLedger: 123456, entries } } });
  });
  await createDraft(page);
  await expect(page.locator('#balances')).toContainText('Data from Stellar RPC · ledger 123456 · native balance only');
  await expect(page.locator('#balances')).toContainText('50.0000000');
  const preview = page.locator('.unsigned-preview');
  await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
  await expect(preview).toContainText('Data from Stellar RPC');
  await expect(preview).toContainText('Unsigned payment of 1.8700001 XLM');
});

const recorded = name => JSON.parse(readFileSync(new URL(`../fixtures/rpc-read/${name}.json`, import.meta.url), 'utf8'));
const recordedSource = recorded('horizon-account');
const recordedRecipient = recorded('horizon-recipient');
const rpcSource = recorded('rpc-account');
const rpcRecipient = recorded('rpc-recipient');
const rpcFees = recorded('rpc-fees');

for (const failure of ['blocked', 'timeout', '503', '404', 'malformed XDR']) {
  test(`recorded RPC read flow: Horizon ${failure}`, async ({ page }) => {
    await installMockFreighter(page, recordedSource.account_id);
    let fallbackCalls = 0;
    await page.route('https://horizon-testnet.stellar.org/**', async route => {
      if (failure === 'blocked') return route.abort('failed');
      if (failure === 'timeout') return; // Held until the browser aborts its bounded request.
      return route.fulfill({ status: failure === '404' ? 404 : 503, json: {} });
    });
    await page.route('https://soroban-testnet.stellar.org/**', async route => {
      const request = route.request().postDataJSON();
      if (!['getLedgerEntries', 'getFeeStats'].includes(request?.method)) return route.fulfill({ status: 400, json: {} });
      fallbackCalls++;
      if (request.method === 'getFeeStats') return route.fulfill({ json: rpcFees });
      const response = request.params.keys.includes(rpcSource.result.entries[0].key) ? rpcSource : rpcRecipient;
      const entries = response.result.entries.filter(entry => request.params.keys.includes(entry.key));
      return route.fulfill({ json: { ...response, result: { ...response.result, entries: failure === 'malformed XDR' ? entries.map(entry => ({ ...entry, xdr: 'bad' })) : entries } } });
    });
    await createDraft(page, recordedSource.account_id, recordedRecipient.account_id);
    const balances = page.locator('#balances');
    const readiness = page.locator('.recipient-readiness').first();
    const preview = page.locator('.unsigned-preview');
    await preview.getByRole('button', { name: /Build unsigned preview/ }).click();
    if (failure === '404' || failure === 'malformed XDR') {
      await expect(preview).toContainText('Preview not built', { timeout: 15_000 });
      await expect(preview.getByTestId('unsigned-preview-xdr')).toHaveCount(0);
      if (failure === '404') {
        await expect(balances).toContainText('Account not funded');
        await expect(readiness).toContainText('Destination not present on Testnet');
        expect(fallbackCalls).toBe(0);
      } else {
        await expect(balances).toContainText('Could not read account balances');
        await expect(readiness).toContainText('Horizon unavailable');
      }
    } else {
      await expect(balances).toContainText('Data from Stellar RPC · ledger 6330194 · native balance only', { timeout: 15_000 });
      await expect(balances).toContainText('23.9999700');
      await expect(readiness).toContainText('Data from Stellar RPC · ledger 6330211', { timeout: 15_000 });
      await expect(preview).toContainText('Unsigned payment of 1.8700001 XLM', { timeout: 15_000 });
      await expect(preview).toContainText('Data from Stellar RPC · ledger 6330194');
      await expect(preview).toContainText('Data from Stellar RPC · ledger 6330211');
      await expect(preview).toContainText('Data from Stellar RPC · ledger 6330212');
      await expect(preview.getByTestId('unsigned-preview-badge')).toHaveText('Not signed · Not submitted');
      if (failure === 'blocked' && process.env.FEYO_RPC_SCREENSHOTS) {
        await balances.screenshot({ path: 'docs/evidence/rpc-balances.png' });
        await readiness.screenshot({ path: 'docs/evidence/rpc-recipient.png' });
        await preview.screenshot({ path: 'docs/evidence/rpc-preview.png' });
      }
    }
    expect(await page.evaluate(() => window.__feyoSignRequests)).toEqual([]);
  });
}
