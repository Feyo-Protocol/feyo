import {test,expect} from '@playwright/test';
import {Keypair,TransactionBuilder,WebAuth,Account,Asset,Operation} from '@stellar/stellar-sdk';
import {installMockFreighter} from './helpers/freighter.mjs';
const passphrase='Test SDF Network ; September 2015';
const recipient='GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const issuer='GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD';
const euroIssuer='GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const assetFields=(asset,prefix='')=>asset.isNative()?{[prefix+'asset_type']:'native'}:{[prefix+'asset_type']:asset.getCode().length<=4?'credit_alphanum4':'credit_alphanum12',[prefix+'asset_code']:asset.getCode(),[prefix+'asset_issuer']:asset.getIssuer()};
async function fixture(page,{issued=false,anchorInvalid=false}={}){
  const signer=Keypair.random(),server=Keypair.random(),source=signer.publicKey();
  const state={posts:0,signs:0,accepted:null,memo:false,anchorPosts:0,anchorReads:0,loseResponse:false};
  const toml=`WEB_AUTH_ENDPOINT = "https://testanchor.stellar.org/auth"\nSIGNING_KEY = "${server.publicKey()}"\nTRANSFER_SERVER_SEP0024 = "https://testanchor.stellar.org/sep24"`;
  await page.exposeFunction('__feyoSignXdr',raw=>{state.signs++;const tx=TransactionBuilder.fromXDR(raw,passphrase);tx.sign(signer);return tx.toXDR();});
  await installMockFreighter(page,source);
  await page.route('https://testanchor.stellar.org/**',async route=>{
    state.anchorReads++;const path=new URL(route.request().url()).pathname;
    const send=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    if(path.endsWith('stellar.toml'))return route.fulfill({status:200,body:toml});
    if(path==='/sep24/info')return send({deposit:{USD:{enabled:true,min_amount:'1',max_amount:'100',fee_fixed:'0'}},withdraw:{USD:{enabled:false}}});
    if(route.request().method()==='POST'){state.anchorPosts++;return send({token:'fixture-only-memory-auth-token'});}
    const tx=anchorInvalid?new TransactionBuilder(new Account(server.publicKey(),'10'),{fee:'100',networkPassphrase:passphrase,timebounds:{minTime:0,maxTime:Math.floor(Date.now()/1000)+120}}).addOperation(Operation.payment({destination:source,asset:Asset.native(),amount:'1'})).build():null;
    if(tx)tx.sign(server);
    return send({transaction:tx?tx.toXDR():WebAuth.buildChallengeTx(server,source,'testanchor.stellar.org',300,passphrase,'testanchor.stellar.org')});
  });
  await page.route('https://horizon-testnet.stellar.org/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname;
    const send=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    if(request.method()==='POST'){
      state.posts++;state.accepted=TransactionBuilder.fromXDR(new URLSearchParams(request.postData()).get('tx'),passphrase);
      return state.loseResponse?route.abort():send({hash:Buffer.from(state.accepted.hash()).toString('hex')});
    }
    if(path==='/paths/strict-receive')return send({_embedded:{records:[{...assetFields(issued?new Asset('EUR',euroIssuer):Asset.native(),'source_'),source_amount:'2',...assetFields(new Asset('USD',issuer),'destination_'),destination_amount:'1',path:[]}]}});
    if(path==='/fee_stats')return send({last_ledger_base_fee:'100',fee_charged:{p70:'100'}});
    if(path==='/ledgers')return send({_embedded:{records:[{sequence:99,base_reserve_in_stroops:5000000,closed_at:new Date().toISOString()}]}});
    if(path.startsWith('/transactions/')){
      const tx=state.accepted;if(!tx)return send({},404);const hash=Buffer.from(tx.hash()).toString('hex'),op=tx.operations[0];
      if(path.endsWith('/operations'))return send({_embedded:{records:[{id:'123456',type:'path_payment_strict_receive',transaction_hash:hash,transaction_successful:true,source_account:source,from:source,to:op.destination,...assetFields(op.sendAsset,'source_'),...assetFields(op.destAsset),source_amount:'2',source_max:op.sendMax,amount:op.destAmount,path:op.path.map(a=>assetFields(a))}]}});
      return send({hash,ledger:99,successful:true,created_at:new Date().toISOString(),source_account:source,operation_count:1});
    }
    const address=path.split('/').pop();
    return send({account_id:address,sequence:'1000',subentry_count:0,num_sponsoring:0,num_sponsored:0,data:address===recipient&&state.memo?{'config.memo_required':'MQ=='}:{},thresholds:{med_threshold:1},signers:[{key:address,type:'ed25519_public_key',weight:1}],balances:[
      {asset_type:'native',balance:'100',selling_liabilities:'0'},
      ...[new Asset('USD',issuer),new Asset('EUR',euroIssuer)].map(a=>({...assetFields(a),balance:'10',selling_liabilities:'0',buying_liabilities:'0',limit:'100',is_authorized:true}))]});
  });
  async function connect(){await page.goto('/app');await page.getByRole('button',{name:'Connect Freighter',exact:true}).click();await expect(page.getByTestId('wallet-public-address')).toHaveText(source);await page.evaluate(()=>{window.__feyoMockWallet.signing='approve';});await page.getByRole('button',{name:'Open test anchor',exact:true}).click();}
  return {state,source,connect};
}
async function reviewPath(page){
  if (await page.getByRole('button',{name:'Open path payments',exact:true}).count()) await page.getByRole('button',{name:'Open path payments',exact:true}).click();
  const panel=page.locator('.path-panel');await panel.getByLabel('Path recipient public address').fill(recipient);
  await panel.getByLabel('Destination asset type').selectOption('issued');await panel.getByLabel('Exact asset code',{exact:true}).fill('USD');
  await panel.getByLabel('Full issuer public address').fill(issuer);await panel.getByLabel('Exact destination amount').fill('1');
  await panel.getByRole('button',{name:'Find payment paths',exact:true}).click();await panel.getByRole('button',{name:/Route 1: send/}).click();
  await panel.getByRole('button',{name:'Build unsigned path payment for review'}).click();
  await expect(panel.getByRole('group',{name:'Unsigned path payment preview'})).toBeVisible();
  await panel.getByRole('checkbox',{name:/I reviewed the exact destination/}).check();return panel;
}
for(const issued of [false,true])test(`path ${issued?'EUR':'XLM'}-to-USD quote, review, separate sign/submit, receipt and reload recovery`,async({page})=>{
  const f=await fixture(page,{issued});await f.connect();const panel=await reviewPath(page);
  await panel.getByRole('button',{name:'Sign path in Freighter',exact:true}).click();await expect(panel.getByRole('button',{name:'Submit saved signed path',exact:true})).toBeVisible();
  expect(f.state.signs).toBe(1);expect(f.state.posts).toBe(0);f.state.loseResponse=true;
  await panel.getByRole('button',{name:'Submit saved signed path',exact:true}).click();await expect(page.getByTestId('verified-path-receipt')).toBeVisible();
  await expect(page.getByTestId('verified-path-receipt')).toContainText(issuer);expect(f.state.posts).toBe(1);
  await f.connect();await page.locator('.path-panel').getByRole('button',{name:'Check exact hash',exact:true}).click();
  await expect(page.getByTestId('verified-path-receipt')).toBeVisible();expect(f.state.posts).toBe(1);
});
test('path refuses a newly memo-required recipient before broadcasting the saved envelope',async({page})=>{
  const f=await fixture(page);await f.connect();const panel=await reviewPath(page);
  await panel.getByRole('button',{name:'Sign path in Freighter',exact:true}).click();await expect(panel.getByRole('button',{name:'Submit saved signed path',exact:true})).toBeVisible();
  f.state.memo=true;await panel.getByRole('button',{name:'Submit saved signed path',exact:true}).click();
  await expect(panel).toContainText('Readiness, wallet, coordination or storage could not be confirmed.');expect(f.state.posts).toBe(0);
  await expect(panel.getByRole('button',{name:'Clear resolved signed path'})).toHaveCount(0);
});
test('declining path signature never saves or submits',async({page})=>{
  const f=await fixture(page);await f.connect();const panel=await reviewPath(page);await page.evaluate(()=>{window.__feyoMockWallet.signing='reject';});
  await panel.getByRole('button',{name:'Sign path in Freighter',exact:true}).click();await expect(panel).toContainText('Wallet rejected the path payment');
  expect(f.state.posts).toBe(0);await expect(panel.getByRole('button',{name:'Submit saved signed path'})).toHaveCount(0);
});
test('anchor info is explicit and sign-in token stays in memory and clears on disconnect',async({page})=>{
  const f=await fixture(page);await f.connect();const panel=page.getByRole('region',{name:'Stellar test anchor',exact:true});
  expect(f.state.anchorReads).toBe(0);await panel.getByRole('button',{name:'Load test anchor information'}).click();await expect(panel).toContainText('minimum 1');
  await panel.getByRole('button',{name:'Sign in to test anchor',exact:true}).click();await expect(panel).toContainText('Signed in to the Stellar Development Foundation test anchor.');
  expect(f.state.anchorPosts).toBe(1);expect(f.state.signs).toBe(1);
  expect(await page.evaluate(()=>JSON.stringify({...localStorage}).includes('fixture-only-memory-auth-token'))).toBe(false);
  await expect(panel).not.toContainText('fixture-only-memory-auth-token');await page.getByRole('button',{name:'Disconnect',exact:true}).click();
  await expect(panel).toContainText('Connect a Testnet wallet to sign in.');await expect(panel).not.toContainText('Signed in to the Stellar');
});
for(const invalid of [false,true])test(`anchor ${invalid?'rejects payment challenge before signing':'handles declined wallet signature'}`,async({page})=>{
  const f=await fixture(page,{anchorInvalid:invalid});await f.connect();await page.evaluate(()=>{window.__feyoMockWallet.signing='reject';});
  const panel=page.getByRole('region',{name:'Stellar test anchor',exact:true});await panel.getByRole('button',{name:'Sign in to test anchor',exact:true}).click();
  await expect(panel.getByRole('button',{name:'Sign in to test anchor',exact:true})).toBeEnabled();await expect(panel).not.toContainText('Signed in to the Stellar');expect(f.state.anchorPosts).toBe(0);expect(f.state.signs).toBe(0);
  if(invalid)expect(await page.evaluate(()=>window.__feyoSignRequests.length)).toBe(0);
});
