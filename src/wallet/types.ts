/**
 * Strongly-typed adapter contract for wallet connections on Stellar Testnet.
 * Public account access and explicit, reviewed Testnet signing only.
 */

export {
  STELLAR_TESTNET_NAME,
  STELLAR_TESTNET_PASSPHRASE,
} from "../lib/stellar/network";

export type WalletStatus = "idle" | "connecting" | "connected" | "error";

export type WalletErrorCode =
  | "not_installed"
  | "user_rejected"
  | "unsupported_network"
  | "connection_lost"
  | "unknown";

export interface WalletError {
  code: WalletErrorCode;
  message: string;
  details?: string;
}

export interface WalletNetwork {
  network: string;
  networkPassphrase: string;
  networkUrl?: string;
  sorobanRpcUrl?: string;
}

export interface WalletAccount {
  /** The Stellar G... public key/address. Secret keys are never requested or stored. */
  address: string;
  network: WalletNetwork;
}

export interface WalletState {
  status: WalletStatus;
  account: WalletAccount | null;
  error: WalletError | null;
}

/**
 * Narrow provider boundary. No submission or secret-key methods.
 * Facilitates dependency injection for mocked-provider testing and SSR safety.
 */
export interface WalletProvider {
  isConnected: () => Promise<{ isConnected: boolean; error?: unknown }>;
  isAllowed?: () => Promise<{ isAllowed: boolean; error?: unknown }>;
  requestAccess: () => Promise<{ address: string; error?: unknown }>;
  getAddress: () => Promise<{ address: string; error?: unknown }>;
  getNetwork: () => Promise<{ network: string; networkPassphrase?: string; error?: unknown }>;
  getNetworkDetails?: () => Promise<{
    network: string;
    networkUrl?: string;
    networkPassphrase?: string;
    sorobanRpcUrl?: string;
    error?: unknown;
  }>;
  signTransaction?: (transactionXdr: string, options: { networkPassphrase: string; address: string }) => Promise<{
    signedTxXdr: string;
    signerAddress: string;
    error?: { code: number; message: string };
  }>;
}

export type FreighterProviderApi = WalletProvider;
export type WalletName = "Freighter" | "Scopuly";

export interface WalletAdapter {
  readonly name: WalletName;
  readonly capabilities: { readonly signTransaction: boolean; readonly submit: false; readonly multisig: false };
  available(): Promise<boolean>;
  getState(): WalletState;
  connect(): Promise<WalletState>;
  refresh(): Promise<WalletState>;
  disconnect(): WalletState;
  confirmActiveTestnetAccount(source: string): Promise<boolean>;
  signReviewedSmartWalletDeployment?(preview: import("../lib/stellar/smart-wallet").DeploymentPreview, approved: boolean, signal?: AbortSignal): Promise<string>;
  signReviewedExtended?(pkg: import("../lib/stellar/extended-payment").ExtendedPackage, options: { approved: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch; now?: () => number }): Promise<{ ok: true; signedXdr: string } | { ok: false; message: string }>;
  signReviewedClaim?(preview: import("../lib/stellar/claim-attempt").ClaimPreview, approved: boolean, options?: { signal?: AbortSignal }): Promise<{ ok: true; value: string } | { ok: false; message: string }>;
  signReviewedPath(
    preview: import("../lib/stellar/path-preview").PathPreview,
    options: {approved:boolean;fetchImpl?:typeof fetch;now?:()=>number;signal?:AbortSignal},
  ): Promise<{ok:true;signedXdr:string;transactionHash:string}|{ok:false;reason:string}>;
  signTestAnchorChallenge(
    account: string,
    options?: import("../lib/anchors/sep10").AnchorSignInOptions,
  ): Promise<import("../lib/anchors/sep10").AnchorAuthResult>;
  signReviewedPayment(
    review: import("../lib/stellar/payment-preview").ReviewedUnsignedTestnetPayment,
    options: import("./payment-signing").SigningOptions
  ): Promise<import("./payment-signing").SigningResult>;
  signReviewedBatch(
    review: import("../lib/payments/batch").ReviewedUnsignedTestnetPaymentBatch,
    options: import("./payment-signing").SigningOptions
  ): Promise<import("./payment-signing").SigningResult>;
  /** Separate trustline signer; the payment signer refuses changeTrust reviews. */
  signReviewedTrustline?(
    review: import("../lib/stellar/trustline").ReviewedTrustline,
    options: import("./payment-signing").SigningOptions & { fetchImpl?: typeof fetch }
  ): Promise<{ ok: true; signedXdr: string } | { ok: false; code: string; message: string }>;
  /** Refundable claimable-balance payment signing; never submits. */
  signReviewedRefundable?(
    review: import("../lib/stellar/refundable-payment").ReviewedRefundablePayment,
    options: { approved?: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch; now?: () => Date }
  ): Promise<import("../lib/stellar/refundable-payment").RefundableResult<string>>;
}
