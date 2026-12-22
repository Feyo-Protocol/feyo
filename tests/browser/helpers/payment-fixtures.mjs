import { expect } from '@playwright/test';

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

async function mockHorizon(page, { recipientStatus = 200, threshold = 1, sourceBalances, subentryCount = 0, numSponsoring = 0, numSponsored = 0, recipientMemoRequired = false } = {}) {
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
    if (path === '/ledgers') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: '5000000' }] } }) });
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
      body: JSON.stringify({ account_id: account, thresholds: { med_threshold: threshold }, signers: [{ key: account, type: "ed25519_public_key", weight: 1 }], sequence: '1000', subentry_count: account === walletAddress ? subentryCount : 0, num_sponsoring: account === walletAddress ? numSponsoring : 0, num_sponsored: account === walletAddress ? numSponsored : 0, data: account === recipientAddress && recipientMemoRequired ? { "config.memo_required": "MQ==" } : {}, balances: (account === recipientAddress || !sourceBalances ? [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0.0000000' }] : sourceBalances).map(line => line.asset_type === 'native' && line.selling_liabilities === undefined ? { ...line, selling_liabilities: '0.0000000' } : line) }),
    });
  });
  return submissions;
}

async function createDraft(page, address = walletAddress, destination = recipientAddress) {
  await page.goto('/app', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(address);
  await page.getByLabel('Recipient G-address or muxed M-address').fill(destination);
  await page.locator('#amount').fill('1.8700001');
  await page.getByRole('button', { name: /Create local draft/ }).click();
}

export { walletAddress, alternateWallet, recipientAddress, issuerAddress, testnetPassphrase, installMockFreighter, mockHorizon, createDraft };
