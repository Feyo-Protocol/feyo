import { TestnetWallet } from "./testnet-wallet";
import type { WalletProvider } from "./types";
import { createFreighterRequestStarter } from "./freighter-requests";
export { createWalletError, isTestnet, isValidStellarPublicKey } from "./testnet-wallet";

// Do not load the extension bridge until the user selects Connect.
const load = async () => {
  const api = await import("@stellar/freighter-api");
  return typeof api.isConnected === "function" ? api : api.default;
};
const start = createFreighterRequestStarter();
async function call<T>(request: (api: Awaited<ReturnType<typeof load>>) => Promise<T>): Promise<T> {
  const api = await load();
  return start(() => request(api));
}
export const defaultFreighterProvider: WalletProvider = {
  isConnected: () => call(api => api.isConnected()),
  isAllowed: () => call(api => api.isAllowed()),
  requestAccess: () => call(api => api.requestAccess()),
  getAddress: () => call(api => api.getAddress()),
  getNetwork: () => call(api => api.getNetwork()),
  getNetworkDetails: () => call(api => api.getNetworkDetails()),
  signTransaction: (xdr, options) => call(api => api.signTransaction(xdr, options)),
};

export class FreighterAdapter extends TestnetWallet {
  constructor(provider: WalletProvider = defaultFreighterProvider) {
    super("Freighter", provider);
  }
}
