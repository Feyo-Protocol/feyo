import { STELLAR_TESTNET_HORIZON_URL } from "../../src/lib/stellar/network";
import {
  createTestnetHorizonVerificationClient,
  verifyTestnetPaymentWithTimeout,
} from "../../src/lib/stellar/payment-verification";
import { createVerifyServer } from "./server";

const INTERNAL_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function resolveTestOnlyHorizonUrl(env: NodeJS.ProcessEnv): string | null {
  const custom = env.FEYO_TEST_HORIZON_URL?.trim();
  if (!custom) return null;
  if (env.FEYO_TEST_MODE !== "1") {
    throw new Error("FEYO_TEST_HORIZON_URL is allowed only when FEYO_TEST_MODE=1.");
  }
  const parsed = new URL(custom);
  const allowedHost =
    ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(parsed.hostname) ||
    INTERNAL_HOST.test(parsed.hostname);
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !allowedHost || parsed.username || parsed.password) {
    throw new Error("FEYO_TEST_HORIZON_URL must point to localhost or a local test container hostname.");
  }
  return parsed.toString().replace(/\/+$/, "");
}

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "0.0.0.0";

let testHorizonUrl: string | null = null;
try {
  testHorizonUrl = resolveTestOnlyHorizonUrl(process.env);
} catch (err) {
  console.error(err instanceof Error ? err.message : "Invalid Horizon configuration.");
  process.exit(1);
}

const metricsEnabled = process.env.FEYO_METRICS === "1" || process.env.FEYO_METRICS === "true";
const server = createVerifyServer(
  testHorizonUrl
    ? {
        metricsEnabled,
        verify: (expected) => {
          const base = testHorizonUrl!;
          const fetchImpl: typeof fetch = (input, init) => {
            const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            const rewritten = raw.startsWith(STELLAR_TESTNET_HORIZON_URL)
              ? `${base}${raw.slice(STELLAR_TESTNET_HORIZON_URL.length)}`
              : raw;
            return globalThis.fetch(rewritten, init);
          };
          const client = createTestnetHorizonVerificationClient({ fetchImpl });
          return verifyTestnetPaymentWithTimeout(expected, { client, timeoutMs: 10_000 });
        },
      }
    : { metricsEnabled },
);

function shutdown(signalName: string) {
  console.log(`Stopping Feyo verify server cleanly (${signalName})...`);
  server.close(() => process.exit(0));
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.listen(port, host, () => {
  console.log(`Feyo verify server listening on port ${port} (Stellar Testnet only).`);
});
