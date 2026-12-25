/** Jodmai for the loop: the built page, an empty database, the loop's mail settings. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testDatabase } from '../../../packages/server/test/database.ts';
import startPostgres from '../../../packages/server/test/global-setup.ts';
import { ORIGIN, PORT, SETUP_CODE, settings } from './settings.ts';

const stopPostgres = await startPostgres();
const database = await testDatabase();
// Nothing of a server's own settings is taken over: run beside its `.env`, the loop must not
// fetch its mail, nor keep files in its store.
for (const name of Object.keys(process.env)) {
  if (/^(MAIL|S3|SEND|POKE|TRUSTED)_|^(STORAGE|HOST)$/.test(name)) delete process.env[name];
}
const data = mkdtempSync(join(tmpdir(), 'loop-'));
Object.assign(process.env, {
  APP_URL: ORIGIN,
  APP_KEY: randomBytes(32).toString('base64'),
  DATABASE_URL: database.url,
  DATA_DIR: data,
  MAIL_ACCOUNT_ID: settings.account,
  MAIL_SEND_TOKEN: settings.sendToken,
  MAIL_BUCKET: settings.bucket.bucket,
  MAIL_ENDPOINT: settings.bucket.endpoint,
  MAIL_ACCESS_KEY_ID: settings.bucket.accessKeyId,
  MAIL_SECRET_ACCESS_KEY: settings.bucket.secretAccessKey,
  ...(settings.bucket.sessionToken && { MAIL_SESSION_TOKEN: settings.bucket.sessionToken }),
  ...(settings.apiUrl && { MAIL_API_URL: settings.apiUrl }),
  PORT: String(PORT),
  SETUP_CODE,
  WEB_DIR: fileURLToPath(new URL('../../../packages/web/dist', import.meta.url)),
});
// Imported only now: the server reads its settings as it starts.
await import('../../../packages/server/src/main.ts');

process.once('SIGTERM', async () => {
  try {
    await database.drop();
    await stopPostgres?.();
  } finally {
    // In a real run the files hold real mail.
    rmSync(data, { recursive: true, force: true });
    process.exit(0);
  }
});
