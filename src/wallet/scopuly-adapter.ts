import { TestnetWallet } from "./testnet-wallet";
import type { WalletProvider } from "./types";

type Injected = Pick<
  WalletProvider,
  "requestAccess" | "getAddress" | "getNetwork"
> & {
  isScopuly: boolean;
  signTransaction: (
    xdr: string,
    opts: { address: string; networkPassphrase: string },
  ) => Promise<{
    signedTxXdr?: string;
    signedXDR?: string;
    signerAddress?: string;
    error?: { code: number; message: string };
  }>;
};

function injected() {
  const provider =
    typeof window === "undefined"
      ? undefined
      : (window as Window & { scopuly?: Injected }).scopuly;
  if (!provider?.isScopuly) throw new Error("Scopuly unavailable");
  return provider;
}

export class ScopulyAdapter extends TestnetWallet {
  constructor(get: () => Injected = injected) {
    super("Scopuly", {
      isConnected: async () => ({ isConnected: get().isScopuly }),
      requestAccess: async () => get().requestAccess(),
      getAddress: async () => get().getAddress(),
      getNetwork: async () => get().getNetwork(),
      signTransaction: async (xdr, options) => {
        const result = await get().signTransaction(xdr, options);
        return {
          signedTxXdr: result.signedTxXdr ?? result.signedXDR ?? "",
          signerAddress: result.signerAddress ?? "",
          error: result.error,
        };
      },
    });
  }
}
