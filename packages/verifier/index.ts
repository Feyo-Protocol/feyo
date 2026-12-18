/**
 * Public entry of the Feyo Testnet payment verifier package.
 *
 * This file only re-exports the app's own verifier (`src/lib/stellar/payment-verification.ts`);
 * there is no second copy of the verification logic. It is read-only: nothing here builds,
 * signs or submits a transaction.
 */
export {
  DEFAULT_VERIFICATION_TIMEOUT_MS,
  createTestnetHorizonVerificationClient,
  isVerifiedTestnetPaymentEvidence,
  prepareTestnetPaymentVerification,
  verifyTestnetPaymentWithTimeout,
} from "../../src/lib/stellar/payment-verification";

export type {
  CreateTestnetHorizonClientOptions,
  ExpectedTestnetPayment,
  PaymentMismatchField,
  PreparedTestnetPaymentVerification,
  TestnetHorizonVerificationClient,
  TestnetPaymentAsset,
  TestnetPaymentVerificationFormInput,
  TestnetPaymentVerificationResult,
  VerificationInputField,
  VerificationInputIssue,
  VerificationStage,
  VerifiedTestnetPaymentEvidence,
  VerifyTestnetPaymentWithTimeoutOptions,
} from "../../src/lib/stellar/payment-verification";
