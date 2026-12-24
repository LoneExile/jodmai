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
