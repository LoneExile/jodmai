/** The app as the browser tests see it: the built page, an empty database, a known code. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testDatabase } from '../../packages/server/test/database.ts';
import startPostgres from '../../packages/server/test/global-setup.ts';
import { ORIGIN, PORT, SETUP_CODE } from './settings.ts';

const stopPostgres = await startPostgres();
const database = await testDatabase();
Object.assign(process.env, {
  APP_URL: ORIGIN,
  APP_KEY: randomBytes(32).toString('base64'),
  DATABASE_URL: database.url,
  PORT: String(PORT),
  SETUP_CODE,
  DATA_DIR: mkdtempSync(join(tmpdir(), 'e2e-')),
  WEB_DIR: fileURLToPath(new URL('../../packages/web/dist', import.meta.url)),
});
await import('../../packages/server/src/main.ts');

process.once('SIGTERM', async () => {
  await database.drop();
  await stopPostgres?.();
  process.exit(0);
});
