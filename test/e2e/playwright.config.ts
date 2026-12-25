import { defineConfig, devices } from '@playwright/test';
import { ORIGIN } from './settings.ts';

export default defineConfig({
  testDir: '.',
  // The mail loop has its own config: it needs its settings and can take an hour.
  testIgnore: 'loop/**',
  // One server with one database: the specs run one after another, in file order.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  use: { baseURL: ORIGIN, trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Set where the browser Playwright downloads cannot run.
        launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
      },
    },
  ],
  webServer: {
    command: 'node server.ts',
    url: `${ORIGIN}/healthz`,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    timeout: 120_000,
  },
});
