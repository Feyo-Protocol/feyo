import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    ".test-build/**",
    "examples/demo-shop/.build/**",
    "packages/mcp-server/dist/**",
    "packages/telegram-bot/dist/**",
    "packages/discord-bot/dist/**",
    "packages/github-action/dist/**",
    "packages/verifier/dist/**",
    "packages/checkout/dist/**",
    "packages/verify-server/dist/**",
    "packages/webhook-watcher/dist/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
