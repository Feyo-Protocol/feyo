export const claimAttemptStorageKey = (source: string) => "feyo.testnet.claim-attempt.v1." + source;
export const paymentAttemptStorageKey = (source: string) => "feyo.testnet.payment-attempt.v1." + source;
export const paymentBatchAttemptStorageKey = (source: string) => "feyo.testnet.payment-attempt.v4." + source;
export const pathAttemptStorageKey = (source: string) => "feyo.testnet.path-attempt.v3." + source;
export const extendedAttemptStorageKey = (source: string) => "feyo.testnet.extended-attempt.v5." + source;
export const smartWalletAttemptStorageKey = (source: string) => "feyo.testnet.smart-wallet-attempt.v1." + source;
export const trustlineAttemptStorageKey = (source: string) => "feyo.testnet.trustline-attempt.v1." + source;
export const refundableAttemptStorageKey = (source: string) => "feyo.testnet.refundable-attempt.v1." + source;
export const testnetAttemptStorageKeys = (source: string) => [paymentAttemptStorageKey(source), claimAttemptStorageKey(source), paymentBatchAttemptStorageKey(source), pathAttemptStorageKey(source), extendedAttemptStorageKey(source), smartWalletAttemptStorageKey(source), trustlineAttemptStorageKey(source), refundableAttemptStorageKey(source)];
/** Presence, even of an invalid record, blocks another transaction kind. Storage errors fail closed at the caller. */
export const hasOtherTestnetAttempt = (storage: Pick<Storage, "getItem">, source: string, ownKey: string) =>
  testnetAttemptStorageKeys(source).some(key => key !== ownKey && storage.getItem(key) !== null);
