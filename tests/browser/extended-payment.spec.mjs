import { test, expect } from '@playwright/test';
import { Address, Asset, Keypair, StrKey, TransactionBuilder, SorobanDataBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk';

const testnetPassphrase = 'Test SDF Network ; September 2015';

async function installMockFreighter(page, address) {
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
        if (wallet.signing === 'hold') await new Promise(resolve => { window.__releaseExtendedSignature = resolve; });
        response = wallet.signing === 'approve'
          ? { signedTransaction: await window.__feyoSignXdr(request.transactionXdr), signerAddress: wallet.address }
          : { apiError: { code: -4, message: 'The user rejected this request.' } };
        window.__completedExtendedSignatures = (window.__completedExtendedSignatures ?? 0) + 1;
      }
      window.postMessage({
        source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE',
        messagedId: request.messageId,
        ...response,
      }, window.location.origin);
    });
  }, { address, passphrase: testnetPassphrase });
}


async function connect(page, key) {
  await page.exposeFunction('__feyoSignXdr', envelope => {
    const tx = TransactionBuilder.fromXDR(envelope, testnetPassphrase);
    tx.sign(key);
    return tx.toXDR();
  });
  await installMockFreighter(page, key.publicKey());
}
const reply = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
async function draft(page, dest) {
  await page.goto('/app');
  await page.getByRole('button', { name: 'Connect Freighter' }).click();
  await expect(page.getByTestId('wallet-public-address')).toBeVisible();
  await page.locator('#recipient').fill(dest);
  await page.locator('#amount').fill('0.1');
  await page.getByRole('button', { name: /Create local draft/ }).click();
}
async function approve(page, panel) {
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; });
  await panel.getByLabel('I reviewed the exact transaction fields and expiry.').check();
  await panel.getByRole('button', { name: 'Sign reviewed package in Freighter' }).click();
  await expect(panel.getByLabel('Signed package (copy manually)')).not.toHaveValue('');
}
const panelFor = page => page.getByRole('region', { name: 'Shared-account and contract payments' });

test('two independent wallets review the same package, enforce current 2-of-3 policy and verify exact payment', async ({ browser, page }) => {
  const keys = [Keypair.random(), Keypair.random(), Keypair.random()];
  const source = keys[0].publicKey(), destination = keys[2].publicKey();
  const signers = keys.map(k => ({ key: k.publicKey(), weight: 1, type: 'ed25519_public_key' }));
  let removed = false, posts = 0, hash = '';
  async function horizon(route) {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === '/fee_stats') return reply(route, { last_ledger_base_fee: '100', fee_charged: { p70: '100' } });
    if (path === '/ledgers') return reply(route, { _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: 5000000 }] } });
    if (request.method() === 'POST') {
      posts++;
      const tx = TransactionBuilder.fromXDR(new URLSearchParams(request.postData()).get('tx'), testnetPassphrase);
      hash = Buffer.from(tx.hash()).toString('hex');
      expect(tx.signatures).toHaveLength(2);
      return reply(route, { hash });
    }
    if (path.startsWith('/transactions')) {
      if (!hash) return reply(route, {}, 404);
      if (path.endsWith('/operations')) return reply(route, { _embedded: { records: [{ id: '1', transaction_hash: hash, transaction_successful: true, type: 'payment', source_account: source, from: source, to: destination, amount: '0.1', asset_type: 'native' }] } });
      return reply(route, { hash, ledger: 100, successful: true, created_at: new Date().toISOString(), source_account: source, operation_count: 1 });
    }
    const address = path.split('/').pop();
    return reply(route, { account_id: address, sequence: '10', subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, thresholds: { med_threshold: address === source ? 2 : 1 }, signers: address === source ? (removed ? [signers[0], signers[2]] : signers) : [{ key: address, weight: 1, type: 'ed25519_public_key' }], data: {}, balances: [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0' }] });
  }
  const other = await browser.newPage();
  try {
    await connect(page, keys[0]); await connect(other, keys[1]);
    await page.route('https://horizon-testnet.stellar.org/**', horizon); await other.route('https://horizon-testnet.stellar.org/**', horizon);
    await draft(page, destination);
    const panel = panelFor(page), cosigner = panelFor(other);
    await panel.getByRole('button', { name: 'Build shared payment' }).click();
    await expect(panel).toContainText('Review shared-account payment');
    await panel.getByLabel('I reviewed the exact transaction fields and expiry.').check();
    await panel.getByLabel('Shared payment validity', { exact: true }).selectOption('900');
    await expect(panel.getByLabel('I reviewed the exact transaction fields and expiry.')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Build shared payment', exact: true }).click();
    await expect(panel.getByLabel('I reviewed the exact transaction fields and expiry.')).not.toBeChecked();
    await panel.getByLabel('Shared account source (G…)').fill(keys[1].publicKey());
    await expect(panel.getByLabel('I reviewed the exact transaction fields and expiry.')).toHaveCount(0);
    await panel.getByLabel('Shared account source (G…)').fill(source);
    await panel.getByRole('button', { name: 'Build shared payment', exact: true }).click();
    await test.info().attach('shared-payment-review', { body: await panel.screenshot(), contentType: 'image/png' });
    await panel.getByRole('button', { name: 'Export signing package' }).click();
    const exported = await panel.getByLabel('Signing package (copy manually)', { exact: true }).inputValue();
    await approve(page, panel);
    await expect(panel).toContainText('Threshold not reached');
    await expect(panel.getByRole('button', { name: 'Save signed attempt' })).toBeDisabled();
    await other.goto('http://127.0.0.1:3100/app');
    await other.getByRole('button', { name: 'Connect Freighter' }).click();
    await expect(other.getByTestId('wallet-public-address')).toHaveText(keys[1].publicKey());
    await cosigner.getByLabel('Import shared signing package').fill(exported);
    await expect(cosigner.getByLabel('Import shared signing package')).toHaveValue(exported);
    await expect(cosigner.getByRole('button', { name: 'Review imported package' })).toBeEnabled();
    await cosigner.getByRole('button', { name: 'Review imported package' }).click();
    await expect(cosigner).toContainText(destination);
    await expect(cosigner).toContainText('1000000 stroops');
    await approve(other, cosigner);
    await panel.getByLabel('Import co-signer signed XDR').fill(await cosigner.getByLabel('Signed package (copy manually)').inputValue());
    await panel.getByRole('button', { name: 'Add co-signer signature' }).click();
    await expect(panel).toContainText('Signature weight 2 / 2');
    await panel.getByRole('button', { name: 'Save signed attempt' }).click();
    await expect(panel).toContainText('Saved · Not submitted');
    expect(posts).toBe(0);
    await page.reload();
    await page.getByRole('button', { name: 'Connect Freighter', exact: true }).click();
    await panel.getByRole('button', { name: 'Load saved attempt for source', exact: true }).click();
    const savedDetails = panel.getByRole('group', { name: 'Saved transaction details' });
    await expect(savedDetails).toContainText(source); await expect(savedDetails).toContainText(destination);
    await expect(savedDetails).toContainText('1000000 stroops'); await expect(savedDetails).toContainText('Expires UTC');
    removed = true;
    await panel.getByRole('button', { name: 'Submit saved attempt' }).click();
    await expect(panel).toContainText('Invalid, unknown or duplicate signature');
    expect(posts).toBe(0);
    removed = false;
    await panel.getByRole('button', { name: 'Submit saved attempt' }).click();
    await expect(panel).toContainText('Verified · Testnet');
    expect(posts).toBe(1);
  } finally { await other.close(); }
});

test('contract review rejects extra authorization and excessive fees, saves, separately submits and verifies event', async ({ page }) => {
  const key = Keypair.random(), source = key.publicKey(), destination = StrKey.encodeContract(new Uint8Array(32).fill(7));
  let mode = 'extra', sent = false, evidence;
  await connect(page, key);
  await page.route('https://horizon-testnet.stellar.org/**', route => reply(route, { account_id: source, sequence: '10', thresholds: { med_threshold: 1 }, signers: [{ key: source, weight: 1, type: 'ed25519_public_key' }], data: {}, balances: [{ asset_type: 'native', balance: '50.0000000' }] }));
  await page.route('https://soroban-testnet.stellar.org/**', async route => {
    const req = route.request().postDataJSON();
    const rpc = result => reply(route, { jsonrpc: '2.0', id: 1, result });
    if (req.method === 'simulateTransaction') {
      const tx = TransactionBuilder.fromXDR(req.params.transaction, testnetPassphrase);
      const invocation = tx.operations[0].func.value;
      const changed = new xdr.InvokeContractArgs({
        contractAddress: mode === 'wrong-contract' ? new Address(destination).toScAddress() : invocation.contractAddress,
        functionName: invocation.functionName,
        args: mode === 'changed' ? [...invocation.args.slice(0, 2), nativeToScVal(1n, { type: 'i128' })] : invocation.args,
      });
      const auth = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(changed), subInvocations: [] }) }).toXDR('base64');
      return rpc({ latestLedger: 100, minResourceFee: mode === 'fee' ? '1000001' : '200', transactionData: new SorobanDataBuilder().setResourceFee(200).build().toXDR('base64'), results: [{ xdr: xdr.ScVal.scvVoid().toXDR('base64'), auth: mode === 'extra' ? [auth, auth] : [auth] }] });
    }
    if (req.method === 'sendTransaction') {
      const signed = req.params.transaction, tx = TransactionBuilder.fromXDR(signed, testnetPassphrase);
      const ext = xdr.ExtensionPoint.v0();
      const event = new xdr.ContractEvent({ ext, contractId: new xdr.ContractId(StrKey.decodeContract(Asset.native().contractId(testnetPassphrase))), type: xdr.ContractEventType.contract, body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics: [nativeToScVal('transfer', { type: 'symbol' }), new Address(source).toScVal(), new Address(destination).toScVal(), nativeToScVal('native', { type: 'string' })], data: nativeToScVal(1000000n, { type: 'i128' }) })) });
      const resultXdr = new xdr.TransactionResult({ feeCharged: 300n, ext: xdr.TransactionResultExt.v0(), result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(new Uint8Array(32))))]) }).toXDR('base64');
      const resultMetaXdr = xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({ ext, txChangesBefore: [], txChangesAfter: [], sorobanMeta: null, events: [], diagnosticEvents: [], operations: [new xdr.OperationMetaV2({ ext, changes: [], events: [event] })] })).toXDR('base64');
      evidence = { status: 'SUCCESS', txHash: Buffer.from(tx.hash()).toString('hex'), ledger: 100, envelopeXdr: signed, resultXdr, resultMetaXdr };
      sent = true;
      return rpc({ status: 'PENDING' });
    }
    return rpc(sent ? evidence : { status: 'NOT_FOUND' });
  });
  await draft(page, destination);
  const panel = panelFor(page), simulate = panel.getByRole('button', { name: 'Simulate contract payment' });
  await simulate.click(); await expect(panel).toContainText('Unexpected transfer simulation result');
  mode = 'fee'; await simulate.click(); await expect(panel).toContainText('Resource fee exceeds limit');
  mode = 'wrong-contract'; await simulate.click(); await expect(panel).toContainText('Unexpected authorization request');
  mode = 'changed'; await simulate.click(); await expect(panel).toContainText('Unexpected authorization request');
  mode = 'ok'; await simulate.click(); await expect(panel).toContainText('Review contract destination');
  await expect(panel).toContainText(Asset.native().contractId(testnetPassphrase));
  await expect(panel).toContainText(destination);
  await test.info().attach('contract-payment-review', { body: await panel.screenshot(), contentType: 'image/png' });
  await approve(page, panel);
  await panel.getByRole('button', { name: 'Save signed attempt' }).click();
  await expect(panel).toContainText('Saved · Not submitted'); expect(sent).toBe(false);
  await panel.getByRole('button', { name: 'Submit saved attempt' }).click();
  await expect(panel).toContainText('Verified exact SAC transfer event'); expect(sent).toBe(true);
});


for (const interrupt of ['cancel', 'storage']) test(`pending extended signature stops on ${interrupt} and ignores the late wallet result`, async ({ page }) => {
  const keys = [Keypair.random(), Keypair.random(), Keypair.random()];
  const source = keys[0].publicKey(), destination = keys[2].publicKey();
  await connect(page, keys[0]);
  let posts = 0;
  await page.route('https://horizon-testnet.stellar.org/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') { posts++; return reply(route, {}); }
    if (path === '/fee_stats') return reply(route, { last_ledger_base_fee: '100', fee_charged: { p70: '100' } });
    if (path === '/ledgers') return reply(route, { _embedded: { records: [{ sequence: 123456, base_reserve_in_stroops: 5000000 }] } });
    const address = path.split('/').pop();
    return reply(route, { account_id: address, sequence: '10', subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, thresholds: { med_threshold: address === source ? 2 : 1 }, signers: (address === source ? keys : [keys[2]]).map(key => ({ key: key.publicKey(), weight: 1, type: 'ed25519_public_key' })), data: {}, balances: [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0' }] });
  });
  await draft(page, destination);
  const panel = panelFor(page);
  await panel.getByRole('button', { name: 'Build shared payment', exact: true }).click();
  await expect(panel).toContainText('Review shared-account payment');
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'hold'; });
  await panel.getByLabel('I reviewed the exact transaction fields and expiry.').check();
  await panel.getByRole('button', { name: 'Sign reviewed package in Freighter' }).click();
  await expect.poll(() => page.evaluate(() => window.__feyoSignRequests.length)).toBe(1);
  if (interrupt === 'cancel') await panel.getByRole('button', { name: 'Stop extended payment request' }).click();
  else await page.evaluate(source => {
    const key = 'feyo.testnet.payment-attempt.v1.' + source;
    localStorage.setItem(key, 'unresolved'); window.dispatchEvent(new StorageEvent('storage', { key }));
  }, source);
  await expect(panel.getByRole('button', { name: 'Stop extended payment request' })).toHaveCount(0);
  await expect(panel).toContainText(interrupt === 'cancel' ? 'Stopped waiting' : 'changed in another tab');
  await page.evaluate(() => { window.__feyoMockWallet.signing = 'approve'; window.__releaseExtendedSignature(); });
  await expect.poll(() => page.evaluate(() => window.__completedExtendedSignatures)).toBe(1);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  await expect(panel.getByLabel('Signed package (copy manually)')).toHaveCount(0);
  expect(posts).toBe(0);
  if (interrupt === 'storage') {
    await panel.getByLabel('I reviewed the exact transaction fields and expiry.').check();
    await panel.getByRole('button', { name: 'Sign reviewed package in Freighter' }).click();
    await expect(panel).toContainText('Resolve existing saved attempts');
    expect(await page.evaluate(() => window.__feyoSignRequests.length)).toBe(1);
  }
});
