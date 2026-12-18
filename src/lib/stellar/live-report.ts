const steps = [
  "network",
  "funding",
  "accounts",
  "missing trustline",
  "wrong issuer",
  "low balance",
  "XLM",
  "issued",
  "memo required",
] as const;
type Step = (typeof steps)[number];

// Never serialize a caught exception, Horizon body, account or envelope.
export function liveReport(
  step: Step,
  status: "passed" | "unavailable" | "failed",
  hash?: string,
) {
  if (
    !steps.includes(step) ||
    !["passed", "unavailable", "failed"].includes(status)
  )
    return "Invalid report";
  return [
    step,
    status,
    ...(hash && /^[a-f0-9]{64}$/.test(hash) ? [hash] : []),
  ].join(" ");
}
