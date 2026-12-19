import { test, expect } from "@playwright/test";
import { Address, Keypair, StrKey, TransactionBuilder, xdr, nativeToScVal } from "@stellar/stellar-sdk";
const key = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 29));
const payer = key.publicKey();
const passphrase = "Test SDF Network ; September 2015";
async function connect(page, mode = "normal") {
  await page.exposeFunction("__signDeployment", envelope => { const tx = TransactionBuilder.fromXDR(envelope, passphrase); tx.sign(key); return tx.toXDR(); });
  await page.addInitScript(({ payer, passphrase, mode }) => {
    if (mode === "unsupported") Object.defineProperty(window, "PublicKeyCredential", { value: undefined });
    if (mode === "cancel") Object.defineProperty(navigator.credentials, "create", { value: async () => { throw new DOMException("cancel", "NotAllowedError"); } });
    if (mode === "failed") Object.defineProperty(navigator.credentials, "create", { value: async () => { throw new DOMException("failed", "UnknownError"); } });
    window.freighter = true; window.__deploymentSignRequests = 0; window.__deploymentSignResponses = 0;
    window.addEventListener("message", async event => {
      const request = event.data;
      if (event.source !== window || request?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      let response = {};
      if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(request.type)) response = { publicKey: payer };
      else if (request.type === "REQUEST_CONNECTION_STATUS") response = { isConnected: true };
      else if (request.type === "REQUEST_ALLOWED_STATUS") response = { isAllowed: true };
      else if (request.type === "REQUEST_NETWORK_DETAILS") response = { networkDetails: { network: "TESTNET", networkPassphrase: passphrase } };
      else if (request.type === "SUBMIT_TRANSACTION") {
        window.__deploymentSignRequests++;
        if (window.__holdDeploymentSign) await new Promise(resolve => { window.__releaseDeploymentSign = resolve; });
        response = { signedTransaction: await window.__signDeployment(request.transactionXdr), signerAddress: payer };
        window.__deploymentSignResponses++;
      }
      window.postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: request.messageId, ...response }, location.origin);
    });
  }, { payer, passphrase, mode });
  await page.route("https://horizon-testnet.stellar.org/**", route => route.fulfill({ json: { account_id: payer, sequence: "100", thresholds: { med_threshold: 1 }, signers: [{ key: payer, weight: 1, type: "ed25519_public_key" }], balances: [{ asset_type: "native", balance: "10.0000000" }] } }));
  await page.route("https://soroban-testnet.stellar.org/**", route => route.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { status: "NOT_FOUND" } } }));
  await page.goto("http://localhost:3100/app");
  await page.getByRole("button", { name: "Connect Freighter" }).click();
  await expect(page.getByTestId("wallet-public-address")).toHaveText(payer);
  if (await page.getByRole("button", { name: "Open passkey smart wallet", exact: true }).count()) await page.getByRole("button", { name: "Open passkey smart wallet", exact: true }).click();
  return page.getByRole("region", { name: "Passkey smart wallet" });
}
test("virtual authenticator registers a real browser passkey, restores public metadata and refuses missing deployment evidence", async ({ page, context }) => {
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  const { authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const panel = await connect(page);
  await panel.getByLabel("I understand the Testnet fee payer and passkey loss risk.").check();
  await panel.getByRole("button", { name: "Register passkey" }).click();
  await expect(panel).toContainText("Passkey registered on this device");
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("feyo.testnet.passkey-wallet.v1")));
  expect(StrKey.isValidContract(stored.address)).toBe(true);
  expect(Object.keys(stored).sort()).toEqual(["address", "credentialId", "network", "payer", "publicKey", "rpId", "version"].sort());
  expect((await client.send("WebAuthn.getCredentials", { authenticatorId })).credentials).toHaveLength(1);
  await page.reload();
  await expect(panel).toContainText(stored.address);
  await expect(panel).toContainText("Prospective contract address");
  await panel.getByLabel("Public deployment transaction hash").fill("ab".repeat(32));
  await panel.getByRole("button", { name: "Check creation and XLM balance" }).click();
  await expect(panel).toContainText("Creation not established");
  await expect(panel.getByRole("button", { name: "Copy receiving address" })).toHaveCount(0);
});
for (const [mode, expected] of [["unsupported", "unsupported"], ["cancel", "cancelled"], ["failed", "setup failed"]]) {
  test("passkey " + mode + " state is explicit and no record is saved", async ({ page }) => {
    const panel = await connect(page, mode);
    await panel.getByLabel("I understand the Testnet fee payer and passkey loss risk.").check();
    await panel.getByRole("button", { name: "Register passkey" }).click();
    await expect(panel.getByRole("status")).toContainText(expected);
    expect(await page.evaluate(() => localStorage.getItem("feyo.testnet.passkey-wallet.v1"))).toBeNull();
  });
}
test("virtual passkey, exact fee payer review, separate signature and submission, independent contract verification and balance reload", async ({ page, context }) => {
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const panel = await connect(page);
  await panel.getByLabel("I understand the Testnet fee payer and passkey loss risk.").check();
  await panel.getByRole("button", { name: "Register passkey" }).click();
  await expect(panel).toContainText("Passkey registered on this device");
  const record = await page.evaluate(() => JSON.parse(localStorage.getItem("feyo.testnet.passkey-wallet.v1")));
  const state = await mockLifecycle(page, record);
  await panel.getByRole("button",{name:"Prepare unsigned deployment"}).click();
  await expect(panel).toContainText("Unsigned Testnet deployment prepared");
  await panel.getByLabel("I reviewed the exact Testnet deployment and fees.").check();
  await panel.getByRole("button",{name:"Sign deployment in Freighter"}).click();
  await expect(panel).toContainText("Signed in the connected wallet. Not submitted.");
  expect(state.sent).toBe(0);
  await panel.getByRole("button",{name:"Submit reviewed Testnet deployment"}).click();
  await expect(panel).toContainText("Creation is unconfirmed");
  expect(state.sent).toBe(1);
  await panel.getByRole("button",{name:"Check creation and XLM balance"}).click();
  await expect(panel).toContainText("XLM SAC balance: 1.2345678");
  await expect(panel).toContainText("Verified creation at ledger 51");
  await page.reload();
  await expect(panel).toContainText(record.address);
  await expect(panel).toContainText("XLM SAC balance: 1.2345678");
  expect(state.sent).toBe(1);
  const previous = state.lookups;
  await panel.getByRole("button", { name: "Check creation and XLM balance" }).click();
  await expect.poll(() => state.lookups).toBeGreaterThan(previous);
  await expect(panel).toContainText("XLM SAC balance: 1.2345678");
});

async function mockLifecycle(page, record) {
  const verifier = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
  const wasm = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
  const verifierWasm = "e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76";
  let sent = 0, envelope = "", lookups = 0;
  await page.route("https://soroban-testnet.stellar.org/**", async route => {
    const req = route.request().postDataJSON();
    let result;
    if (req.method === "simulateTransaction") {
      const tx = TransactionBuilder.fromXDR(req.params.transaction,passphrase);
      const op = tx.operations[0];
      if (op.func.type === "hostFunctionTypeCreateContractV2") {
        expect(tx.source).toBe(payer);
        expect(Buffer.from(op.func.value.executable.value.toBytes()).toString("hex")).toBe(wasm);
        const auth = new xdr.SorobanAuthorizationEntry({ credentials:xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
          rootInvocation:new xdr.SorobanAuthorizedInvocation({function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(op.func.value),subInvocations:[]}) });
        const data = new xdr.SorobanTransactionData({ext:xdr.SorobanTransactionDataExt.v0(),resources:new xdr.SorobanResources({footprint:new xdr.LedgerFootprint({readOnly:[],readWrite:[]}),instructions:1,diskReadBytes:0,writeBytes:0}),resourceFee:xdr.Int64.fromString("1000")});
        result = {minResourceFee:"1000",transactionData:data.toXDR("base64"),latestLedger:50,results:[{xdr:new Address(record.address).toScVal().toXDR("base64"),auth:[auth.toXDR("base64")]}]};
      } else result = {latestLedger: 52, results:[{xdr:nativeToScVal(12345678n,{type:"i128"}).toXDR("base64"),auth:[]}]};
    } else if (req.method === "sendTransaction") {
      sent++; envelope=req.params.transaction;
      expect(await page.evaluate(p=>JSON.parse(localStorage.getItem("feyo.testnet.smart-wallet-attempt.v1."+p)).hash,payer)).toMatch(/^[0-9a-f]{64}$/);
      result={status:"PENDING"};
    } else if (req.method === "getTransaction") {
      lookups++;
      result=envelope?{status:"SUCCESS",ledger:51,envelopeXdr:envelope,resultXdr:new xdr.TransactionResult({feeCharged:1100n,ext:xdr.TransactionResultExt.v0(),result:xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(new Uint8Array(32))))])}).toXDR("base64")}:{status:"NOT_FOUND"};
    } else if (req.method === "getLedgerEntries") {
      result={latestLedger: 52, entries:req.params.keys.map((k,i)=>{
        const address=req.params.keys.length===1||i===1?verifier:record.address, code=address===verifier?verifierWasm:wasm;
        return {key:k,xdr:xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({ext:xdr.ExtensionPoint.v0(),contract:new Address(address).toScAddress(),key:xdr.ScVal.scvLedgerKeyContractInstance(),durability:xdr.ContractDataDurability.persistent,val:xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({executable:xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(Buffer.from(code,"hex"))),storage:[]}))})).toXDR("base64")};
      })};
    } else result={error:"unexpected"};
    await route.fulfill({json:{jsonrpc:"2.0",id:1,result}});
  });
  return { get sent() { return sent; }, get lookups() { return lookups; } };
}

for (const interrupt of ["cancel", "storage"]) test("pending passkey deployment signature stops on " + interrupt + " and ignores late authorization", async ({ page, context }) => {
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const panel = await connect(page);
  await panel.getByLabel("I understand the Testnet fee payer and passkey loss risk.").check();
  await panel.getByRole("button", { name: "Register passkey" }).click();
  await expect(panel).toContainText("Passkey registered on this device");
  const record = await page.evaluate(() => JSON.parse(localStorage.getItem("feyo.testnet.passkey-wallet.v1")));
  const state = await mockLifecycle(page, record);
  await panel.getByRole("button", { name: "Prepare unsigned deployment" }).click();
  await expect(panel).toContainText("Unsigned Testnet deployment prepared");
  await panel.getByLabel("I reviewed the exact Testnet deployment and fees.").check();
  await page.evaluate(() => { window.__holdDeploymentSign = true; });
  await panel.getByRole("button", { name: "Sign deployment in Freighter" }).click();
  await expect.poll(() => page.evaluate(() => window.__deploymentSignRequests)).toBe(1);
  if (interrupt === "cancel") await panel.getByRole("button", { name: "Stop passkey wallet request" }).click();
  else await page.evaluate(source => {
    const key = "feyo.testnet.extended-attempt.v5." + source;
    localStorage.setItem(key, "unresolved"); window.dispatchEvent(new StorageEvent("storage", { key }));
  }, payer);
  await expect(panel).toContainText(interrupt === "cancel" ? "Stopped waiting" : "changed in another tab");
  await expect(panel.getByRole("button", { name: "Stop passkey wallet request" })).toHaveCount(0);
  await page.evaluate(() => window.__releaseDeploymentSign());
  await expect.poll(() => page.evaluate(() => window.__deploymentSignResponses)).toBe(1);
  await expect(panel.getByRole("button", { name: "Submit reviewed Testnet deployment" })).toHaveCount(0);
  expect(state.sent).toBe(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("feyo.testnet.passkey-wallet.v1")))).toEqual(record);
});
