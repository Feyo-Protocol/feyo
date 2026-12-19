const testnetPassphrase = "Test SDF Network ; September 2015";
export async function installMockFreighter(page, address) {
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
