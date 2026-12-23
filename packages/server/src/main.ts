/** Starts the server. */
import { serve } from '@hono/node-server';
import { generateSetupCode, isClaimed } from './auth/setup.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { migrate } from './db/migrate.ts';
import { createApp } from './http/app.ts';
import { consoleLog as log } from './log.ts';

try {
  const config = loadConfig(process.env);
  const db = createDb(config.databaseUrl);
  await migrate(db);
  const setupCode = (await isClaimed(db)) ? null : (config.setupCode ?? generateSetupCode());
  if (setupCode) {
    log.info(
      config.setupCode
        ? `first run: open ${config.appUrl.origin} and enter the value of SETUP_CODE`
        : `first run: open ${config.appUrl.origin} and enter this setup code: ${setupCode}`,
    );
  }
  const app = createApp({ db, config, setupCode, clock: () => new Date(), log });
  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, ({ port }) =>
    log.info(`listening on ${config.host}:${port}`),
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.close(() => void db.destroy());
    });
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  log.error(error.message);
  process.exitCode = 1;
}
