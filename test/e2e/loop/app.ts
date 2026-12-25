/** Jodmai for the loop: the built page, an empty database, the mail settings as they are. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testDatabase } from '../../../packages/server/test/database.ts';
import startPostgres from '../../../packages/server/test/global-setup.ts';
import { ORIGIN, PORT, SETUP_CODE } from './settings.ts';

const stopPostgres = await startPostgres();
const database = await testDatabase();
Object.assign(process.env, {
  APP_URL: ORIGIN,
  APP_KEY: randomBytes(32).toString('base64'),
  DATABASE_URL: database.url,
  DATA_DIR: mkdtempSync(join(tmpdir(), 'loop-')),
  PORT: String(PORT),
  SETUP_CODE,
  WEB_DIR: fileURLToPath(new URL('../../../packages/web/dist', import.meta.url)),
});
// Imported only now: the server reads its settings as it starts.
await import('../../../packages/server/src/main.ts');

process.once('SIGTERM', async () => {
  await database.drop();
  await stopPostgres?.();
  process.exit(0);
});
