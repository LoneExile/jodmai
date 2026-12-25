import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/worker/vitest.config.ts',
      {
        test: {
          name: 'unit',
          include: ['packages/{core,providers,web}/test/**/*.test.ts'],
          exclude: ['packages/core/test/complexity.test.ts'],
        },
      },
      {
        test: {
          name: 'complexity',
          include: [
            'packages/*/test/**/*.complexity.test.ts',
            'packages/core/test/complexity.test.ts',
          ],
          // Timings: after the others, one file at a time, with the machine to itself.
          sequence: { groupOrder: 1 },
          fileParallelism: false,
          globalSetup: 'packages/server/test/global-setup.ts',
        },
      },
      {
        test: {
          name: 'server',
          include: ['packages/server/test/**/*.test.ts'],
          exclude: ['packages/server/test/**/*.complexity.test.ts'],
          // Starts PostgreSQL unless TEST_DATABASE_URL already names one.
          globalSetup: 'packages/server/test/global-setup.ts',
        },
      },
    ],
  },
});
