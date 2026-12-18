import { TestnetWallet } from "./testnet-wallet";
import type { WalletProvider } from "./types";
export { createWalletError, isTestnet, isValidStellarPublicKey } from "./testnet-wallet";

// Do not load the extension bridge until the user selects Connect.
const load = () => import("@stellar/freighter-api");
export const defaultFreighterProvider: WalletProvider = {
  isConnected: async () => (await load()).isConnected(),
  isAllowed: async () => (await load()).isAllowed(),
  requestAccess: async () => (await load()).requestAccess(),
  getAddress: async () => (await load()).getAddress(),
  getNetwork: async () => (await load()).getNetwork(),
  getNetworkDetails: async () => (await load()).getNetworkDetails(),
  signTransaction: async (xdr, options) => (await load()).signTransaction(xdr, options),
};

export class FreighterAdapter extends TestnetWallet {
  constructor(provider: WalletProvider = defaultFreighterProvider) {
    super("Freighter", provider);
  }
}
