/**
 * The mail loop's own run, `pnpm loop`: the settings of settings.ts for a real domain, or
 * `LOOP_STAND_IN=1` for the stand-in.
 */
import { defineConfig, devices } from '@playwright/test';
import { ORIGIN, settings } from './settings.ts';

const node = (script: string) => ({
  command: `node ${script}`,
  reuseExistingServer: false,
  gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 10_000 },
  timeout: 120_000,
});

export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  // A real provider takes minutes, not milliseconds.
  timeout: settings.waitMs + 60_000,
  use: { baseURL: ORIGIN },
  // What Playwright keeps of a failure shows the screen, with the addresses of a real run.
  preserveOutput: 'never',
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
      },
    },
  ],
  webServer: [
    ...(process.env.LOOP_STAND_IN
      ? [{ ...node('stand-in.ts'), port: Number(new URL(settings.apiUrl as string).port) }]
      : []),
    { ...node('app.ts'), url: `${ORIGIN}/healthz` },
  ],
});
