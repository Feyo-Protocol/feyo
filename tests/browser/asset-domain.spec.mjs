import { test, expect } from '@playwright/test';

// SEP-1 issuer domain check (#70): informational only, fixtures only.
const walletAddress = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const issuer = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const secondIssuer = 'GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3';
const tomlUrl = 'https://testanchor.stellar.org/.well-known/stellar.toml';

async function setup(page, { toml, domain = "testanchor.stellar.org" }) {
  await page.addInitScript((address) => {
    window.freighter = true;
    window.addEventListener('message', (event) => {
      const request = event.data;
      if (event.source !== window || request?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;
      let response = {};
      if (request.type === 'REQUEST_ACCESS' || request.type === 'REQUEST_PUBLIC_KEY') response = { publicKey: address };
      else if (request.type === 'REQUEST_CONNECTION_STATUS') response = { isConnected: true };
      else if (request.type === 'REQUEST_ALLOWED_STATUS') response = { isAllowed: true };
      else if (request.type === 'REQUEST_NETWORK_DETAILS') response = { networkDetails: { network: 'TESTNET', networkUrl: 'https://horizon-testnet.stellar.org', networkPassphrase: 'Test SDF Network ; September 2015' } };
      window.postMessage({ source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: request.messageId, ...response }, window.location.origin);
    });
  }, walletAddress);
  const writes = [];
  await page.route('https://horizon-testnet.stellar.org/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') { writes.push(path); await route.abort(); return; }
    if (path === '/ledgers') {
      await route.fulfill({ json: { _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: 5000000 }] } } });
      return;
    }
    const account = path.split('/').pop();
    const body = account === walletAddress
      ? { account_id: account, sequence: '1', subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [
        { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '10.0000000' },
        { asset_type: 'credit_alphanum4', asset_code: 'EURT', asset_issuer: secondIssuer, balance: '10.0000000' },
        { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0' }] }
      : { account_id: account, sequence: '1', home_domain: domain, balances: [{ asset_type: 'native', balance: '1.0000000' }] };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.route(tomlUrl, toml);
  await page.goto('/app');
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.getByTestId('wallet-public-address')).toHaveText(walletAddress);
  await page.locator('#asset').selectOption(`issued:USDC:${issuer}`);
  return writes;
}

const serve = (body, status = 200) => (route) => route.fulfill({ status, contentType: 'text/plain', headers: { 'Access-Control-Allow-Origin': '*' }, body });
const check = (page) => page.getByTestId('asset-domain-check');

test('linked: the issuer names testanchor.stellar.org and its stellar.toml lists the exact asset', async ({ page }) => {
  const writes = await setup(page, { toml: serve(`[[CURRENCIES]]\ncode="USDC"\nissuer="${issuer}"\nname="<script>window.__xss=1</script>"\n`) });
  await expect(check(page).getByRole('status')).toBeEmpty();
  await check(page).getByRole('button', { name: 'Check issuer domain' }).click();
  await expect(check(page)).toContainText('Result: Listed by testanchor.stellar.org');
  await expect(check(page)).toContainText('does not mean the asset is safe or official');
  await expect(check(page)).not.toContainText(/verified/i);
  await expect(page.locator('.issuer-full code')).toHaveText(issuer);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await expect(page.getByRole('button', { name: /Create local draft/ })).toBeEnabled();
  expect(writes).toEqual([]);
});

test('not listed: the same code from another issuer does not count', async ({ page }) => {
  await setup(page, { toml: serve(`[[CURRENCIES]]\ncode="USDC"\nissuer="${secondIssuer}"\n`) });
  await check(page).getByRole('button', { name: 'Check issuer domain' }).click();
  await expect(check(page)).toContainText('Result: Not listed by testanchor.stellar.org');
  await expect(check(page)).toContainText('same code from another issuer does not count');
});

test('unavailable: a missing file is "could not check", not a failure', async ({ page }) => {
  await setup(page, { toml: serve('missing', 404) });
  await check(page).getByRole('button', { name: 'Check issuer domain' }).click();
  await expect(check(page)).toContainText('Result: Could not check');
  await expect(check(page)).toContainText('This is not a failed check');
  await expect(page.getByRole('button', { name: /Create local draft/ })).toBeEnabled();
});

test('changing the asset discards a late answer', async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await setup(page, { toml: async (route) => { await gate; await serve(`[[CURRENCIES]]\ncode="USDC"\nissuer="${issuer}"\n`)(route); } });
  await check(page).getByRole('button', { name: 'Check issuer domain' }).click();
  await expect(check(page)).toContainText('Reading the issuer account');
  await page.locator('#asset').selectOption(`issued:EURT:${secondIssuer}`);
  release();
  await expect(check(page).getByRole('button', { name: 'Check issuer domain' })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(check(page)).not.toContainText('Listed by');
  await page.locator('#asset').selectOption('native:XLM');
  await expect(check(page)).toHaveCount(0);
});

test('a domain outside the connection policy is inconclusive without a request', async ({ page }) => {
  let requests = 0;
  await setup(page, { domain: 'other.example', toml: serve('') });
  await page.route('https://other.example/**', route => { requests++; return route.abort(); });
  await check(page).getByRole('button', { name: 'Check issuer domain' }).click();
  await expect(check(page)).toContainText('Result: Could not check');
  await expect(check(page)).toContainText('browser connection policy');
  expect(requests).toBe(0);
  await expect(page.getByRole('button', { name: /Create local draft/ })).toBeEnabled();
});
