"use client";

import { usePrivacySettings } from "./PrivacySettings";

export function SensitiveAmount({ value, unit, reveal = false, className }: {
  value: string | number | bigint;
  unit?: string;
  /** Explicit transaction review and signing amounts remain visible by design. */
  reveal?: boolean;
  className?: string;
}) {
  const { hideBalances } = usePrivacySettings();
  if (hideBalances && !reveal) {
    return <span className={className} data-testid="privacy-hidden-amount" aria-label="Amount hidden">Hidden</span>;
  }
  return <span className={className} data-testid="privacy-visible-amount">{value}{unit ? ` ${unit}` : ""}</span>;
}
