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
        try {
          const result = await get().signTransaction(xdr, options);
          return {
            signedTxXdr: result.signedTxXdr ?? result.signedXDR ?? "",
            signerAddress: result.signerAddress ?? "",
            error: result.error,
          };
        } catch (error) {
          // The injected provider rejects with { code, message }, unlike Freighter's result object.
          const code = error && typeof error === "object" && "code" in error && typeof error.code === "number" ? error.code : -1;
          return { signedTxXdr: "", signerAddress: "", error: { code, message: "Scopuly could not authorize this request." } };
        }
      },
    });
  }
}
