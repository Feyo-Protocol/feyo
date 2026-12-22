export function remainingPreviewSeconds(maxTime: string, nowMilliseconds: number): number {
  if (!/^[1-9]\d*$/.test(maxTime) || !Number.isFinite(nowMilliseconds)) return 0;
  const nowSeconds = BigInt(Math.floor(nowMilliseconds / 1000));
  const remaining = BigInt(maxTime) - nowSeconds;
  return remaining > BigInt(0) ? Number(remaining) : 0;
}

export function formatRemainingPreviewTime(seconds: number): string {
  const bounded = Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 0;
  const minutes = Math.floor(bounded / 60);
  const remaining = bounded % 60;
  return `${minutes}:${String(remaining).padStart(2, "0")}`;
}
