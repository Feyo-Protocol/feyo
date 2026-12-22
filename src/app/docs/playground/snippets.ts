import type { TestnetPaymentVerificationFormInput } from "../../../../packages/verifier";

export interface PlaygroundSnippetInput {
  request: {
    pageUrl: string;
    destination: string;
    amount: string;
    assetType: "native" | "issued";
    assetCode: string;
    issuer: string;
  };
  verification: TestnetPaymentVerificationFormInput;
}

export interface PlaygroundSnippets {
  checkout: string;
  verifier: string;
  curl: string;
}

function jsString(value: string): string {
  return JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function requestAssetExpression(input: PlaygroundSnippetInput["request"]): string {
  return input.assetType === "native"
    ? '"XLM"'
    : `{ code: ${jsString(input.assetCode)}, issuer: ${jsString(input.issuer)} }`;
}

function verificationAsset(input: TestnetPaymentVerificationFormInput) {
  return input.assetType === "native"
    ? { type: "native" as const }
    : { type: "issued" as const, code: input.assetCode, issuer: input.issuer };
}

export function createPlaygroundSnippets(input: PlaygroundSnippetInput): PlaygroundSnippets {
  const verification = input.verification;
  const checkout = `import { createCheckoutLink } from "@feyo/testnet-checkout-kit";

const result = createCheckoutLink(
  ${jsString(input.request.pageUrl)},
  ${jsString(input.request.destination)},
  ${jsString(input.request.amount)},
  ${requestAssetExpression(input.request)},
);

console.log(result);`;

  const verifier = `import {
  createTestnetHorizonVerificationClient,
  prepareTestnetPaymentVerification,
  verifyTestnetPaymentWithTimeout,
} from "@feyo/testnet-payment-verifier";

const prepared = prepareTestnetPaymentVerification({
  transactionHash: ${jsString(verification.transactionHash)},
  source: ${jsString(verification.source)},
  destination: ${jsString(verification.destination)},
  amount: ${jsString(verification.amount)},
  assetType: ${jsString(verification.assetType)},
  assetCode: ${jsString(verification.assetCode)},
  issuer: ${jsString(verification.issuer)},
});

if (!prepared.ok) {
  const result = {
    status: "invalid_request",
    network: "testnet",
    issues: prepared.issues.map((issue) => issue.message),
    message: "Check the expected payment details. No Horizon request was made.",
  };
  console.log(JSON.stringify(result, null, 2));
} else {
  const result = await verifyTestnetPaymentWithTimeout(prepared.expected, {
    client: createTestnetHorizonVerificationClient(),
    timeoutMs: 10_000,
  });
  console.log(JSON.stringify(result, null, 2));
}`;

  const body = {
    transactionHash: verification.transactionHash,
    source: verification.source,
    destination: verification.destination,
    amount: verification.amount,
    asset: verificationAsset(verification),
  };
  const curl = [
    "curl --include --silent --show-error \\",
    `  --request POST ${shellQuote("http://127.0.0.1:8787/v1/verify")} \\`,
    `  --header ${shellQuote("Content-Type: application/json")} \\`,
    `  --data-raw ${shellQuote(JSON.stringify(body))}`,
  ].join("\n");

  return { checkout, verifier, curl };
}
