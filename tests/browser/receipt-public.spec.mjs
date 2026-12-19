import {test, expect} from '@playwright/test';
test('receipt page refuses an invalid fragment without a wallet or submission', async ({page}) => {
  await page.goto('/app/receipt#invalid');
  await expect(page.getByRole('heading',{name:/receipt/i}).first()).toBeVisible();
  await expect(page.locator('body')).toContainText(/invalid|incomplete|not valid|not a valid/i);
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});


test('a public receipt claim requires fresh matching ledger evidence in every engine',async({page})=>{
 const source='GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',destination='GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ',hash='ab'.repeat(32);
 let reads=0;
 await page.route('https://horizon-testnet.stellar.org/**',route=>{reads++;return route.fulfill({json:new URL(route.request().url()).pathname.endsWith('/operations')?{_embedded:{records:[{id:'123',transaction_hash:hash,transaction_successful:true,type:'payment',source_account:source,from:source,to:destination,amount:'1.0000000',asset_type:'native'}]}}:{hash,ledger:100,successful:true,created_at:'2026-12-19T10:00:00Z',source_account:source,operation_count:1}});});
 await page.goto(`/app/receipt#v=1&hash=${hash}&source=${source}&destination=${destination}&amount=1&asset=native`);
 await expect(page.getByRole('heading',{name:'Claimed, not checked'})).toBeVisible();expect(reads).toBe(0);
 await page.getByRole('button',{name:'Check payment',exact:true}).click();await expect(page.getByTestId('verified-receipt')).toBeVisible();expect(reads).toBe(2);
});
