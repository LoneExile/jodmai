/** The app as the browser tests see it: the built page, an empty database, a known code. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testDatabase } from '../../packages/server/test/database.ts';
import startPostgres from '../../packages/server/test/global-setup.ts';
import { startBucket } from './bucket.ts';
import { BUCKET_PORT, ENV_FILE, ORIGIN, POKE_SECRET, PORT, SETUP_CODE } from './settings.ts';

const stopPostgres = await startPostgres();
const database = await testDatabase();
const command = {
  APP_URL: ORIGIN,
  APP_KEY: randomBytes(32).toString('base64'),
  DATABASE_URL: database.url,
  DATA_DIR: mkdtempSync(join(tmpdir(), 'e2e-')),
};
writeFileSync(ENV_FILE, JSON.stringify(command), { mode: 0o600 });
await startBucket(BUCKET_PORT);
Object.assign(process.env, command, {
  // Mail arrives as it does in use: left in a bucket, and fetched.
  MAIL_BUCKET: 'mail',
  MAIL_ENDPOINT: `http://127.0.0.1:${BUCKET_PORT}`,
  MAIL_ACCESS_KEY_ID: 'e2e',
  MAIL_SECRET_ACCESS_KEY: 'e2e-secret',
  MAIL_SEND_TOKEN: 'e2e-send-token',
  MAIL_ACCOUNT_ID: 'e2e',
  MAIL_API_URL: `http://127.0.0.1:${BUCKET_PORT}`,
  POKE_SECRET,
  PORT: String(PORT),
  SETUP_CODE,
  WEB_DIR: fileURLToPath(new URL('../../packages/web/dist', import.meta.url)),
});
await import('../../packages/server/src/main.ts');

process.once('SIGTERM', async () => {
  await database.drop();
  await stopPostgres?.();
  process.exit(0);
});
