import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const PORT = 3310;
export const ORIGIN = `http://localhost:${PORT}`;
export const SETUP_CODE = 'E2E-SETUP-CODE-0001';
/** Where the server says what its command line needs, so that tests can run commands. */
export const ENV_FILE = join(tmpdir(), `jodmai-e2e-${PORT}.json`);
