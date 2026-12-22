import { defineConfig, devices } from '@playwright/test';

const chromiumLaunch = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
  : undefined;

// The dedicated cross-browser suite covers landing/docs keyboard navigation and overflow.
// Requests, public receipt verification and inspection also run in every engine and the phone profile.
// Legacy navigation mixes Freighter fixtures and Chromium-only clipboard permissions; its full
// assertions remain on Chromium, with wallet-free equivalents in cross-browser/receipt-public.
// Other Chromium-only suites: wallet signing/attempt fixtures, fake camera media, and backup downloads.
const everywhere = ['cross-browser.spec.mjs', 'payment-requests.spec.mjs', 'transaction-inspector.spec.mjs', 'receipt-public.spec.mjs'];
const port = Number(process.env.FEYO_BROWSER_PORT ?? 3100);

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '*.spec.mjs',
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
  retries: 0,
  workers: process.env.CI ? 2 : undefined,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure'
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: chromiumLaunch } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: everywhere },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testMatch: everywhere },
    { name: 'mobile-chrome', use: { ...devices['Pixel 7'], launchOptions: chromiumLaunch }, testMatch: everywhere }
  ],
  webServer: {
    command: `npm run start -- --hostname 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000
  },
  reporter: process.env.CI ? 'github' : 'list'
});
