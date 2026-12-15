import { defineConfig, devices } from '@playwright/test'

const PORT = Number(process.env.E2E_PORT ?? 3100)
const baseURL = `http://localhost:${PORT}`
const PLAIN_PORT = Number(process.env.E2E_PLAIN_PORT ?? PORT + 1)
// Test workers read the plain server's address from here (see `plainURL` in tests/helpers/e2e.ts).
process.env.E2E_PLAIN_PORT = String(PLAIN_PORT)

/**
 * E2E tests run against a production build (`next build && next start`) backed by a freshly
 * seeded SQLite database in `.e2e/`, so they never touch the developer's local database.
 * See scripts/e2e-server.sh for the server lifecycle.
 *
 * A second server (scripts/e2e-plain-server.sh) serves the same build with the demo account
 * picker switched off, for the tests of that switch. Playwright starts the servers one after the
 * other, so the second finds the build and the database copy the first one made.
 */
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.e2e.spec.ts',
  globalSetup: './tests/e2e/global-setup.ts',
  forbidOnly: !!process.env.CI,
  // No retries, in CI either: a test that only passes on a second attempt is a failure to look
  // into, and a retry would report it as passed.
  retries: 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      grepInvert: /@site-wide/,
    },
    {
      // A test tagged @site-wide changes a feature flag, which every visitor and every other test
      // sees at once: with the shop flag off, /shop/cart is a 404 for a test that happens to load
      // it in the same second on another worker. These tests run after all others have finished,
      // one at a time.
      name: 'site-wide',
      use: { ...devices['Desktop Chrome'] },
      grep: /@site-wide/,
      dependencies: ['chromium'],
      workers: 1,
    },
  ],
  webServer: [
    {
      command: 'bash scripts/e2e-server.sh',
      url: baseURL,
      reuseExistingServer: false,
      timeout: 600_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { E2E_PORT: String(PORT) },
    },
    {
      command: 'bash scripts/e2e-plain-server.sh',
      url: `http://localhost:${PLAIN_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { E2E_PLAIN_PORT: String(PLAIN_PORT) },
    },
  ],
})
