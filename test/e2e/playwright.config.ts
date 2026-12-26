import { defineConfig, devices } from '@playwright/test';
import { GUIDED_ORIGIN, ORIGIN } from './settings.ts';

const browser = {
  ...devices['Desktop Chrome'],
  // Set where the browser Playwright downloads cannot run.
  launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
};
const server = (origin: string, env: Record<string, string> = {}) => ({
  command: 'node server.ts',
  env,
  url: `${origin}/healthz`,
  reuseExistingServer: false,
  gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 10_000 },
  timeout: 120_000,
});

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
    { name: 'chromium', use: browser, testIgnore: ['loop/**', 'guided.spec.ts'] },
    { name: 'guided', use: { ...browser, baseURL: GUIDED_ORIGIN }, testMatch: 'guided.spec.ts' },
  ],
  webServer: [server(ORIGIN), server(GUIDED_ORIGIN, { GUIDED: '1' })],
});
