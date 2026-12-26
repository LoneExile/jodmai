import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const PORT = 3310;
export const ORIGIN = `http://localhost:${PORT}`;
/** The stand-in for the mail Worker's bucket. */
export const BUCKET_PORT = PORT + 1;
export const BUCKET = `http://127.0.0.1:${BUCKET_PORT}/mail`;
export const POKE_SECRET = 'a-poke-secret-for-the-browser-tests';
export const SETUP_CODE = 'E2E-SETUP-CODE-0001';
/** Where the server says what its command line needs, so that tests can run commands. */
export const ENV_FILE = join(tmpdir(), `jodmai-e2e-${PORT}.json`);
/** A second server, where mail is set up from the app, and its stand-in for Cloudflare. */
export const GUIDED_PORT = PORT + 10;
export const GUIDED_ORIGIN = `http://localhost:${GUIDED_PORT}`;
export const GUIDED_STAND_IN = `http://127.0.0.1:${GUIDED_PORT + 1}`;
export const GUIDED_ENV_FILE = join(tmpdir(), `jodmai-e2e-${GUIDED_PORT}.json`);
