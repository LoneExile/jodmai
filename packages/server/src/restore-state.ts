/**
 * The `restore` service of `compose.yaml` notes in the data folder where its swap stands. Cut off
 * in the middle of one, the database and the stored mail may not belong together.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Why the app may not run on this data yet, or null. */
export async function halfRestored(dataDir: string): Promise<string | null> {
  const state = await readFile(join(dataDir, '.restore-state'), 'utf8').catch(() => '');
  return /^(swap|undo)-/.test(state)
    ? 'a restore was cut off half way. Finish it: docker compose run --rm restore --resume'
    : null;
}
