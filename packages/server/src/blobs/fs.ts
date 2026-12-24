import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type BlobStore, blobPath, hashOf, verified } from './index.ts';

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function fsBlobStore(directory: string): BlobStore {
  const file = (sha256: string) => join(directory, blobPath(sha256));
  const size = async (path: string) =>
    (
      await stat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      })
    )?.size;

  /** A file's name is held by its directory, and a new directory's by its own parent. */
  const syncNames = async (parent: string) => {
    await syncDirectory(parent);
    await syncDirectory(dirname(parent));
    await syncDirectory(directory);
  };

  return {
    async put(bytes) {
      const sha256 = hashOf(bytes);
      const target = file(sha256);
      const result = { sha256, size: bytes.length };
      const parent = dirname(target);
      // A size that differs means an earlier copy was damaged: write it again.
      if ((await size(target)) === bytes.length) {
        // Whoever wrote it may have died before its name was on the disk.
        await syncNames(parent);
        return result;
      }

      await mkdir(parent, { recursive: true });
      // Write beside, flush, then rename: the name only ever holds whole files.
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        const handle = await open(temporary, 'wx', 0o600);
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
      await syncNames(parent);
      return result;
    },
    async get(sha256) {
      return verified(sha256, await readFile(file(sha256)));
    },
    async has(sha256) {
      return (await size(file(sha256))) !== undefined;
    },
    async delete(sha256) {
      await rm(file(sha256), { force: true });
    },
  };
}
