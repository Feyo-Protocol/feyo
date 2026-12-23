import { signSmartWalletDeployment, type DeploymentPreview } from "../lib/stellar/smart-wallet";
import { withDeadline } from "../lib/async/bounded";
import { checkWalletSignature, freshPolicy, type ExtendedPackage } from "../lib/stellar/extended-payment";
import { signReviewedClaim, type ClaimPreview } from "../lib/stellar/claim-attempt";
import { isValidStellarPublicKey } from "../lib/stellar/address";
import {
  STELLAR_TESTNET_NAME,
  STELLAR_TESTNET_PASSPHRASE,
} from "../lib/stellar/network";
import type { ReviewedUnsignedTestnetPayment } from "../lib/stellar/payment-preview";
import { signReviewedTestnetPayment, signReviewedTestnetPaymentBatch, type SigningOptions, type SigningResult } from "./payment-signing";
import { signReviewedTrustline, type ReviewedTrustline } from "../lib/stellar/trustline";
import { signReviewedRefundablePayment, type ReviewedRefundablePayment } from "../lib/stellar/refundable-payment";
import { signInTestAnchor, type AnchorSignInOptions, type AnchorAuthResult } from "../lib/anchors/sep10";
import { signReviewedPath, type PathPreview } from "../lib/stellar/path-preview";
import {
  type WalletProvider, type WalletAdapter, type WalletName,
  type WalletAccount,
  type WalletError,
  type WalletErrorCode,
  type WalletState,
} from "./types";

export { isValidStellarPublicKey };

/**
 * Validates if the given network details match the supported Stellar Testnet.
 */
export function isTestnet(network: string, passphrase?: string): boolean {
  if (passphrase) {
    return passphrase.trim() === STELLAR_TESTNET_PASSPHRASE;
  }
  const normalized = network.trim().toUpperCase();
  return normalized === STELLAR_TESTNET_NAME || normalized === "TEST NET";
}

/**
 * Creates an error descriptor for wallet integration issues.
 */
export function createWalletError(
  code: WalletErrorCode,
  message: string,
  details?: string
): WalletError {
  return { code, message, details };
}

export class TestnetWallet implements WalletAdapter {
  get capabilities() {
    return { signTransaction: !!this.provider.signTransaction, submit: false, multisig: false } as const;
  }

  async available() {
    try {
      const result = await this.provider.isConnected();
      return result.isConnected && !result.error;
    } catch { return false; }
  }

  private provider: WalletProvider;
  private state: WalletState = { status: "idle", account: null, error: null };
  private listeners: Set<(state: WalletState) => void> = new Set();

  constructor(readonly name: WalletName, provider: WalletProvider) {
    this.provider = provider;
  }

  /**
   * Retrieves the current immutable snapshot of the wallet state.
   */
  public getState(): WalletState {
    return this.state;
  }

  /**
   * Subscribes to wallet state changes. Returns an unsubscribe teardown function.
   */
  public subscribe(listener: (state: WalletState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(newState: WalletState): void {
    this.state = newState;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  /**
   * Initiates a genuine connection to the wallet on Stellar Testnet without initiating any transaction.
   */
  public async connect(): Promise<WalletState> {
    this.setState({ status: "connecting", account: null, error: null });

    try {
      // 1. Verify the wallet is present in the browser
      let connectedCheck: { isConnected: boolean; error?: unknown };
      try {
        connectedCheck = await this.provider.isConnected();
      } catch (err) {
        const error = createWalletError(
          "not_installed",
          `${this.name} wallet was not detected. Install the extension and refresh.`,
          err instanceof Error ? err.message : String(err)
        );
        this.setState({ status: "error", account: null, error });
        return this.state;
      }

      if (connectedCheck.error || !connectedCheck.isConnected) {
        const error = createWalletError(
          "not_installed",
          `${this.name} wallet is not installed or enabled. Install the ${this.name} browser extension to continue.`,
          connectedCheck.error ? String(connectedCheck.error) : undefined
        );
        this.setState({ status: "error", account: null, error });
        return this.state;
      }

      // 2. Request user access
      let accessResult: { address: string; error?: unknown };
      try {
        accessResult = await this.provider.requestAccess();
      } catch (err) {
        const error = createWalletError(
          "user_rejected",
          `Connection request was rejected or dismissed in ${this.name}.`,
          err instanceof Error ? err.message : String(err)
        );
        this.setState({ status: "error", account: null, error });
        return this.state;
      }

      if (accessResult.error || !accessResult.address) {
        const error = createWalletError(
          "user_rejected",
          `${this.name} connection request was not authorized by the user.`,
          accessResult.error ? String(accessResult.error) : undefined
        );
        this.setState({ status: "error", account: null, error });
        return this.state;
      }

      const address = accessResult.address;
      if (!isValidStellarPublicKey(address)) {
        const error = createWalletError(
          "unknown",
          `Received an invalid public address from ${this.name}. Expected an Ed25519 public key (G...).`
        );
        this.setState({ status: "error", account: null, error });
        return this.state;
      }

      // 3. Inspect and strictly validate network (Stellar Testnet requirement)
      let networkDetails: {
        network: string;
        networkPassphrase?: string;
        networkUrl?: string;
        sorobanRpcUrl?: string;
        error?: unknown;
      };

      try {
        if (this.provider.getNetworkDetails) {
          networkDetails = await this.provider.getNetworkDetails();
        } else {
          networkDetails = await this.provider.getNetwork();
        }
      } catch (err) {
        const error = createWalletError(
          "unknown",
          `Failed to retrieve active network details from ${this.name}.`,
          err instanceof Error ? err.message : String(err)
        );
        this.setState({ status: "error", account: null, error });
        return this.state;
      }

      const activeNetwork = networkDetails.network || "";
      const activePassphrase = networkDetails.networkPassphrase || "";

      if (networkDetails.error || activeNetwork.toUpperCase() !== STELLAR_TESTNET_NAME || activePassphrase !== STELLAR_TESTNET_PASSPHRASE) {
        const error = createWalletError(
          "unsupported_network",
          `${this.name} is set to ${activeNetwork || "an unsupported network"}. Feyo requires Stellar Testnet (${STELLAR_TESTNET_PASSPHRASE}) in this milestone.`,
          `Detected passphrase: "${activePassphrase}"`
        );
        this.setState({ status: "error", account: null, error });
        return this.state;
      }

      const current = await this.provider.getAddress();
      if (current.error || current.address !== address) {
        this.setState({ status: "error", account: null, error: createWalletError("connection_lost", "Cannot confirm the active wallet account. Reconnect and try again.") });
        return this.state;
      }
      // 4. Success: store only public address and network details in memory
      const account: WalletAccount = {
        address,
        network: {
          network: activeNetwork,
          networkPassphrase: activePassphrase,
          networkUrl: networkDetails.networkUrl,
          sorobanRpcUrl: networkDetails.sorobanRpcUrl,
        },
      };

      this.setState({ status: "connected", account, error: null });
      return this.state;
    } catch (unexpected) {
      const error = createWalletError(
        "unknown",
        `An unexpected error occurred while connecting to ${this.name}.`,
        unexpected instanceof Error ? unexpected.message : String(unexpected)
      );
      this.setState({ status: "error", account: null, error });
      return this.state;
    }
  }

  /** Re-reads the authorized public account and network without prompting to sign. */
  public async refresh(): Promise<WalletState> {
    if (this.state.status !== "connected" || !this.state.account) return this.state;
    const session = this.state;
    try {
      const [addressResult, networkDetails]: [
        Awaited<ReturnType<WalletProvider["getAddress"]>>,
        { network: string; networkPassphrase?: string; networkUrl?: string; sorobanRpcUrl?: string; error?: unknown },
      ] = await Promise.all([
        this.provider.getAddress(),
        this.provider.getNetworkDetails ? this.provider.getNetworkDetails() : this.provider.getNetwork(),
      ]);
      if (this.state !== session) return this.state;
      if (addressResult.error || !addressResult.address) {
        return this.disconnect();
      }
      const network = networkDetails.network || "";
      const passphrase = networkDetails.networkPassphrase || "";
      if (networkDetails.error || network.toUpperCase() !== STELLAR_TESTNET_NAME || passphrase !== STELLAR_TESTNET_PASSPHRASE) {
        const error = createWalletError(
          "unsupported_network",
          `${this.name} is set to ${network || "an unsupported network"}. Feyo requires Stellar Testnet (${STELLAR_TESTNET_PASSPHRASE}).`,
          `Detected passphrase: "${passphrase}"`
        );
        this.setState({ status: "error", account: null, error });
        return this.state;
      }
      if (!isValidStellarPublicKey(addressResult.address)) return this.disconnect();
      const account: WalletAccount = {
        address: addressResult.address,
        network: {
          network,
          networkPassphrase: passphrase,
          networkUrl: networkDetails.networkUrl,
          sorobanRpcUrl: networkDetails.sorobanRpcUrl,
        },
      };
      if (account.address !== this.state.account.address || account.network.networkPassphrase !== this.state.account.network.networkPassphrase) {
        this.setState({ status: "connected", account, error: null });
      }
    } catch {
      if (this.state === session) return this.disconnect();
    }
    return this.state;
  }

  signReviewedSmartWalletDeployment(preview: DeploymentPreview, approved: boolean, signal?: AbortSignal) {
    return signSmartWalletDeployment(preview, this.provider, () => this.confirmActiveTestnetAccount(preview.payer), approved, signal);
  }

  /** Explicit dedicated package review. No submission or private key access. */
  public async signReviewedExtended(pkg: ExtendedPackage, options: { approved: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch; now?: () => number }): Promise<{ ok: true; signedXdr: string } | { ok: false; message: string }> {
    const signer = this.state.account?.address;
    const session = this.state;
    try {
      return await withDeadline(async signal => {
        const guarded = { ...options, signal };
        const snapshot: ExtendedPackage = JSON.parse(JSON.stringify(pkg));
        if (!guarded.approved || !signer || !this.provider.signTransaction || guarded.signal?.aborted || !await this.confirmActiveTestnetAccount(signer)) throw Error("Explicit review and active Testnet wallet required");
        const before = await freshPolicy(snapshot, guarded);
        if (!before.policy.signers.some(s => s.key === signer && s.weight > 0) || (snapshot.kind === "contract" && signer !== before.summary.source)) throw Error("Wallet is not a current eligible signer");
        if (this.state !== session || guarded.signal?.aborted || !await this.confirmActiveTestnetAccount(signer)) throw Error("Wallet context changed");
        const result = await this.provider.signTransaction(snapshot.unsignedXdr, { address: signer, networkPassphrase: STELLAR_TESTNET_PASSPHRASE });
        if (result.error || result.signerAddress !== signer || guarded.signal?.aborted || this.state !== session || !await this.confirmActiveTestnetAccount(signer)) throw Error("Wallet rejected or context changed");
        const after = await freshPolicy(snapshot, guarded);
        if (this.state !== session || guarded.signal?.aborted) throw Error("Wallet context changed");
        return { ok: true as const, signedXdr: checkWalletSignature(snapshot, result.signedTxXdr, signer, after.account, BigInt(Math.floor((guarded.now ?? Date.now)() / 1000))) };
      }, { signal: options.signal, timeoutMs: 30_000 });
    } catch { return { ok: false, message: "Wallet authorization refused or changed. No transaction was submitted." }; }
  }

  /** Validate and authorize one strict-receive payment, without broadcasting. */
  public signReviewedPath(preview: PathPreview, options: {approved:boolean;fetchImpl?:typeof fetch;now?:()=>number;signal?:AbortSignal}) {
    return signReviewedPath(preview,this.provider,()=>this.state,options);
  }

  /** Separate SEP-10-only challenge signing; never passes through the payment signer. */
  public signTestAnchorChallenge(account: string, options: AnchorSignInOptions = {}): Promise<AnchorAuthResult> {
    return signInTestAnchor(account, this.provider, () => this.state, options);
  }

  public signReviewedClaim(preview: ClaimPreview, approved: boolean, options: { signal?: AbortSignal } = {}) {
    return signReviewedClaim(preview, this.provider, () => this.confirmActiveTestnetAccount(preview.source), approved, options);
  }

  /** Authorize one reviewed Testnet envelope in the wallet; never submit it. */
  public signReviewedPayment(review: ReviewedUnsignedTestnetPayment, options: SigningOptions): Promise<SigningResult> {
    return signReviewedTestnetPayment(review, this.provider, () => this.state, options, this.name);
  }

  /** Separate trustline signing boundary; never submits. */
  public signReviewedTrustline(review: ReviewedTrustline, options: SigningOptions & { fetchImpl?: typeof fetch }) {
    return signReviewedTrustline(review, this.provider, () => this.state, options, this.name);
  }

  /** Sign one reviewed refundable claimable-balance payment; never submits. */
  public signReviewedRefundable(review: ReviewedRefundablePayment, options: { approved?: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch; now?: () => Date } = {}) {
    return signReviewedRefundablePayment(review, this.provider, () => this.state, options, this.name);
  }

  /** Sign one reviewed, decoded multi-payment batch; never submit it. */
  public signReviewedBatch(review: import("../lib/payments/batch").ReviewedUnsignedTestnetPaymentBatch, options: import("./payment-signing").SigningOptions): Promise<SigningResult> {
    return signReviewedTestnetPaymentBatch(review, this.provider, () => this.state, options, this.name);
  }

  /** Submission needs a fresh extension check, not a cached connection snapshot. */
  public async confirmActiveTestnetAccount(source: string): Promise<boolean> {
    if (this.state.status !== "connected" || this.state.account?.address !== source ||
      this.state.account.network.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE) return false;
    try {
      const [connection, address, network] = await Promise.all([
        this.provider.isConnected(),
        this.provider.getAddress(),
        this.provider.getNetworkDetails ? this.provider.getNetworkDetails() : this.provider.getNetwork(),
      ]);
      return !connection.error && connection.isConnected && !address.error && address.address === source &&
        !network.error && network.network.toUpperCase() === "TESTNET" &&
        network.networkPassphrase === STELLAR_TESTNET_PASSPHRASE &&
        this.state.status === "connected" && this.state.account?.address === source &&
        this.state.account.network.networkPassphrase === STELLAR_TESTNET_PASSPHRASE;
    } catch {
      return false;
    }
  }

  /**
   * Resets the local application connection state without claiming that
   * the wallet browser extension permissions were revoked.
   */
  public disconnect(): WalletState {
    this.setState({ status: "idle", account: null, error: null });
    return this.state;
  }
}
