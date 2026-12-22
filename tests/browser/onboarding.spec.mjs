import { test, expect } from '@playwright/test';
const address = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const other = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
async function setup(page, path = '/app') {
  await page.addInitScript(address => {
    window.freighter = true; window.__account = address;
    window.addEventListener('message', event => {
      const r = event.data; if (event.source !== window || r?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;
      const response = ['REQUEST_ACCESS','REQUEST_PUBLIC_KEY'].includes(r.type) ? {publicKey:window.__account} : r.type === 'REQUEST_NETWORK_DETAILS' ? {networkDetails:{network:'TESTNET',networkPassphrase:'Test SDF Network ; September 2015'}} : r.type === 'REQUEST_CONNECTION_STATUS' ? {isConnected:true} : {isAllowed:true};
      window.postMessage({source:'FREIGHTER_EXTERNAL_MSG_RESPONSE',messagedId:r.messageId,...response},location.origin);
    });
  }, address);
  const state = { funded: false, funding: 0 };
  await page.route('https://horizon-testnet.stellar.org/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/ledgers') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: 5000000 }] } }) });
    return route.fulfill({status:state.funded ? 200 : 404, contentType:'application/json', body: JSON.stringify({ account_id: path.split('/').pop(), sequence:'1', subentry_count:0, num_sponsoring:0, num_sponsored:0, balances:[{asset_type:'native',balance:'10000.0000000',selling_liabilities:'0'}] })});
  });
  await page.route('https://friendbot.stellar.org/**', async route => { state.funding++; state.funded = true; await route.fulfill({status:200,body:'{}'}); });
  await page.goto(path); return state;
}
test('only an unfunded connected account can request one funding operation, then balances are reread', async ({page}) => {
  const state = await setup(page); await expect(page.getByRole('button',{name:'Get free test XLM'})).toHaveCount(0);
  await page.getByRole('button',{name:'Connect Freighter'}).click();
  await page.getByRole('button',{name:'Get free test XLM'}).click();
  await expect(page.locator('#balances')).toContainText('10000.0000000');
  expect(state.funding).toBe(1); await expect(page.getByRole('button',{name:'Get free test XLM'})).toHaveCount(0);
  const checklist = page.getByRole('region',{name:'Getting started'});
  await expect(checklist).toContainText('Fund the account — Done');
  await expect(checklist).toContainText('Verify — Not complete');
  await checklist.getByRole('button',{name:'Hide getting started'}).click(); await page.reload();
  await expect(checklist.getByRole('button',{name:'Show getting started'})).toBeVisible();
});
test('receiving hides the address when disconnected, copies exact text and replaces it on account change', async ({page,context}) => {
  await context.grantPermissions(['clipboard-read','clipboard-write']);
  const state = await setup(page, '/app/receive'); state.funded = true;
  await expect(page.getByRole('img',{name:'Public Testnet receiving address QR'})).toHaveCount(0);
  await page.getByRole('button',{name:'Connect Freighter'}).click();
  await page.getByRole('button',{name:'Copy receiving address'}).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address);
  await expect(page.getByRole('img',{name:'Public Testnet receiving address QR'})).toBeVisible();
  await page.evaluate(other => {window.__account = other; window.dispatchEvent(new Event('focus'));},other);
  await expect(page.getByTestId('wallet-public-address')).toHaveText(other);
  await expect(page.getByLabel('Full receiving address')).toHaveText(other.match(/.{1,4}/g).join(' '));
  await page.setViewportSize({width:390,height:844}); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

async function incomingFixture(page, records) {
  await page.addInitScript(() => {
    window.__streams = [];
    window.EventSource = class {
      constructor() { this.closed = false; window.__streams.push(this); queueMicrotask(() => this.onopen?.()); }
      close() { this.closed = true; }
    };
    window.Notification = class { static permission = 'denied'; };
  });
  await page.route('https://horizon-testnet.stellar.org/**', route => {
    if (new URL(route.request().url()).pathname.endsWith('/payments')) return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({_embedded:{records:records.map(id => ({id:String(id),paging_token:String(id),type:'payment',transaction_successful:true,transaction_hash:'ab'.repeat(32),from:other,to:address,amount:'1.0000000',asset_type:'native',created_at:'2026-12-19T10:00:00Z'}))}})});
    return route.fallback();
  });
}
test('two tabs share one watcher, reconnect without repeats and hand over after the leader closes', async ({page,context}) => {
  const records = [1];
  const state = await setup(page); state.funded = true; await incomingFixture(page,records); await page.reload();
  await page.getByRole('button',{name:'Connect Freighter'}).click();
  await page.getByRole('button',{name:'Watch incoming payments'}).click();
  await expect(page.locator('#incoming')).toContainText('Connection: live');
  await expect(page.getByTestId('incoming-payment')).toHaveCount(0);
  const follower = await context.newPage();
  const nextState = await setup(follower); nextState.funded = true; await incomingFixture(follower,records); await follower.reload();
  await follower.getByRole('button',{name:'Connect Freighter'}).click();
  await follower.getByRole('button',{name:'Watch incoming payments'}).click();
  await expect(follower.locator('#incoming')).toContainText('Waiting for the watching tab');
  expect(await follower.evaluate(() => window.__streams.length)).toBe(0);
  records.unshift(2);
  await page.evaluate(() => { window.__streams[0].onerror?.(); window.__streams[0].onmessage?.(); });
  await expect(page.getByTestId('incoming-payment')).toHaveCount(1);
  await expect(follower.getByTestId('incoming-payment')).toHaveCount(1);
  await page.evaluate(() => window.__streams[0].onmessage?.());
  await expect(page.getByTestId('incoming-payment')).toHaveCount(1);
  await page.close();
  await expect(follower.locator('#incoming')).toContainText('Connection: live');
  records.unshift(3);
  await follower.evaluate(() => window.__streams[0].onmessage?.());
  await expect(follower.getByTestId('incoming-payment')).toHaveCount(2);
  await follower.getByRole('button',{name:'Stop watching payments'}).click();
  await expect(follower.locator('#incoming')).toContainText('Connection: stopped');
  expect(await follower.evaluate(() => window.__streams.every(s => s.closed))).toBe(true);
});


test('switching account while Friendbot is pending ignores the old funding answer', async ({page}) => {
  const state = await setup(page);
  let release; const gate = new Promise(resolve => { release = resolve; });
  await page.route('https://friendbot.stellar.org/**', async route => { await gate; state.funded = true; await route.fulfill({status:200,body:'{}'}); });
  await page.route(`https://horizon-testnet.stellar.org/accounts/${other}`, route => route.fulfill({status:404,body:'{}'}));
  await page.getByRole('button',{name:'Connect Freighter'}).click();
  await page.getByRole('button',{name:'Get free test XLM'}).click();
  await page.evaluate(other => {window.__account=other;window.dispatchEvent(new Event('focus'));},other);
  await expect(page.getByTestId('wallet-public-address')).toHaveText(other);
  release();
  await expect(page.locator('#balances')).toContainText('Account not funded');
  await expect(page.getByRole('button',{name:'Get free test XLM'})).toBeVisible();
  await expect(page.locator('#balances')).not.toContainText('10000.0000000');
});
