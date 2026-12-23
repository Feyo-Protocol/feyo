/**
 * Is there any saved Testnet attempt in this browser? A hint for warnings only: the payment modules
 * still validate and interlock saved attempts themselves before anything is signed or submitted.
 */
export type SavedAttemptState = "present" | "absent" | "unreadable";

export function savedAttemptState(storage: Pick<Storage, "getItem" | "key" | "length"> | null): SavedAttemptState {
  if (!storage) return "unreadable";
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith("feyo.testnet.") && key.includes("attempt.") && storage.getItem(key) !== null) return "present";
    }
    return "absent";
  } catch {
    return "unreadable";
  }
}

/** Merely touching `localStorage` can throw when the browser blocks site data. */
export function browserSavedAttemptState(): SavedAttemptState {
  try {
    return savedAttemptState(window.localStorage);
  } catch {
    return "unreadable";
  }
}
