/** The app as the browser tests see it: the built page, an empty database, a known code. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testDatabase } from '../../packages/server/test/database.ts';
import startPostgres from '../../packages/server/test/global-setup.ts';
import { startBucket } from './bucket.ts';
import {
  BUCKET_PORT,
  ENV_FILE,
  GUIDED_ENV_FILE,
  GUIDED_ORIGIN,
  GUIDED_PORT,
  GUIDED_STAND_IN,
  ORIGIN,
  POKE_SECRET,
  PORT,
  SETUP_CODE,
} from './settings.ts';

const stopPostgres = await startPostgres();
const database = await testDatabase();
const command = {
  APP_URL: ORIGIN,
  APP_KEY: randomBytes(32).toString('base64'),
  DATABASE_URL: database.url,
  DATA_DIR: mkdtempSync(join(tmpdir(), 'e2e-')),
};
const shared = {
  WEB_DIR: fileURLToPath(new URL('../../packages/web/dist', import.meta.url)),
  SETUP_CODE,
};
if (process.env.GUIDED) {
  // No mail set by the environment: it is set up from the app, against a stand-in.
  const { fakeAccount } = await import('../../packages/providers/test/cloudflare-account.ts');
  const account = fakeAccount('post.example');
  // Single sign-on too, against a provider that says at once who is signed in there.
  const { CLIENT, startIssuer } = await import('../../packages/server/test/auth/issuer.ts');
  const issuer = await startIssuer();
  Object.assign(command, {
    OIDC_ISSUER: issuer.url,
    OIDC_CLIENT_ID: CLIENT.id,
    OIDC_CLIENT_SECRET: CLIENT.secret,
  });
  await startBucket(GUIDED_PORT + 1, undefined, (request) => {
    // What the owner does by hand in Cloudflare's dashboard.
    if (new URL(request.url).pathname !== '/zones/by-hand') return account.fetch(request);
    account.routingOn('post.example');
    return Promise.resolve(Response.json({}));
  });
  const commands = { ...command, APP_URL: GUIDED_ORIGIN };
  writeFileSync(GUIDED_ENV_FILE, JSON.stringify(commands), { mode: 0o600 });
  Object.assign(process.env, command, shared, {
    APP_URL: GUIDED_ORIGIN,
    MAIL_ENDPOINT: GUIDED_STAND_IN,
    MAIL_API_URL: GUIDED_STAND_IN,
    PORT: String(GUIDED_PORT),
  });
} else {
  writeFileSync(ENV_FILE, JSON.stringify(command), { mode: 0o600 });
  await startBucket(BUCKET_PORT);
  Object.assign(process.env, command, shared, {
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
  });
}
await import('../../packages/server/src/main.ts');

process.once('SIGTERM', async () => {
  await database.drop();
  await stopPostgres?.();
  process.exit(0);
});
