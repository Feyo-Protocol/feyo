import { defineConfig, devices } from '@playwright/test';

const chromiumLaunch = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
  : undefined;

// Specs that also run in Firefox, WebKit and the phone profile: the landing page, docs, the
// workspace pages (requests, receipt link, inspect) and keyboard/overflow checks.
// Every other spec stays Chromium-only for now. Those specs drive the Freighter message bridge and
// recorded Horizon fixtures, and have only been verified in Chromium; moving one over needs a run
// in each engine first, so none is silently weakened.
const everywhere = ['navigation.spec.mjs', 'payment-requests.spec.mjs', 'transaction-inspector.spec.mjs', 'receipt-public.spec.mjs'];

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '*.spec.mjs',
  forbidOnly: !!process.env.CI,
  workers: process.env.CI ? 1 : undefined,
  use: {
    baseURL: 'http://127.0.0.1:3100',
    trace: 'retain-on-failure'
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: chromiumLaunch } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: everywhere },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testMatch: everywhere },
    { name: 'mobile-chrome', use: { ...devices['Pixel 7'], launchOptions: chromiumLaunch }, testMatch: everywhere }
  ],
  webServer: {
    command: 'npm run start -- --hostname 127.0.0.1 --port 3100',
    url: 'http://127.0.0.1:3100',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000
  },
  reporter: process.env.CI ? 'github' : 'list'
});
