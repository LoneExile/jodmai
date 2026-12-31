/** The app does not start on data a restore left half swapped. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { halfRestored } from '../../src/restore-state.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'state-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('halfRestored', () => {
  it.each([
    'swap-db 2026-12-31_120000',
    'swap-data-out 2026-12-31_120000',
    'swap-data-in 2026-12-31_120000',
    'swap-compose 2026-12-31_120000',
    'undo-db 2026-12-31_120000',
    'undo-drop 2026-12-31_120000',
  ])('says to finish a restore left at %s', async (state) => {
    await writeFile(join(folder, '.restore-state'), `${state}\n`);
    expect(await halfRestored(folder)).toContain('restore --resume');
  });

  // Before the swap nothing that runs is touched; after it the two belong together.
  it.each(['staging 2026-12-31_120000', 'swapped 2026-12-31_120000', 'forget x', ''])(
    'lets the app run at %j',
    async (state) => {
      await writeFile(join(folder, '.restore-state'), state);
      expect(await halfRestored(folder)).toBeNull();
    },
  );

  it('lets the app run where no restore ever was', async () => {
    expect(await halfRestored(folder)).toBeNull();
  });
});
