import { createHash } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryObjectStore } from '@jodmai/providers/object-store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { type BlobStore, CorruptBlob } from '../../src/blobs/index.ts';
import { objectBlobStore } from '../../src/blobs/s3.ts';

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fsPromises>();
  return { ...real, rename: vi.fn(real.rename) };
});

const data = new TextEncoder().encode('Subject: hello\r\n\r\nbody\r\n');
const hash = createHash('sha256').update(data).digest('hex');
const key = `blobs/${hash.slice(0, 2)}/${hash}`;

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

type Setup = {
  store: BlobStore;
  /** Every object kept, by its path. */
  keys(): Promise<string[]>;
  corrupt(): Promise<void>;
};

const setups: [string, () => Promise<Setup>][] = [
  [
    'disk',
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'blobs-'));
      directories.push(directory);
      return {
        store: fsBlobStore(directory),
        keys: async () =>
          (await readdir(directory, { recursive: true, withFileTypes: true }))
            .filter((entry) => entry.isFile())
            .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1)),
        corrupt: () => writeFile(join(directory, key), 'other bytes'),
      };
    },
  ],
  [
    'object store',
    async () => {
      const objects = memoryObjectStore();
      return {
        store: objectBlobStore(objects, 'mail/'),
        keys: async () =>
          (await objects.list('mail/', 100)).map((o) => o.key.slice('mail/'.length)),
        corrupt: () => objects.put(`mail/${key}`, new TextEncoder().encode('other bytes')),
      };
    },
  ],
];

describe.each(setups)('blobs on %s', (_name, create) => {
  it('keeps one object per content and reads it back', async () => {
    const { store, keys } = await create();
    const first = await store.put(data);
    expect(first).toEqual({ sha256: hash, size: data.length });
    expect(await store.put(data)).toEqual(first);
    expect(await keys()).toEqual([key]);
    expect(new Uint8Array(await store.get(hash))).toEqual(data);
    expect(await store.has(hash)).toBe(true);
  });

  it('notices bytes that changed', async () => {
    const { store, corrupt } = await create();
    await store.put(data);
    await corrupt();
    await expect(store.get(hash)).rejects.toBeInstanceOf(CorruptBlob);
  });

  it('forgets what is deleted', async () => {
    const { store, keys } = await create();
    await store.put(data);
    await store.delete(hash);
    expect(await store.has(hash)).toBe(false);
    await expect(store.get(hash)).rejects.toThrow();
    expect(await keys()).toEqual([]);
    await store.delete(hash);
  });

  it('takes nothing but a hash as a name', async () => {
    const { store } = await create();
    for (const name of ['../../../etc/passwd', hash.toUpperCase(), `${hash}/x`, '']) {
      await expect(store.get(name)).rejects.toThrow(/not a blob hash/);
      await expect(store.has(name)).rejects.toThrow(/not a blob hash/);
      await expect(store.delete(name)).rejects.toThrow(/not a blob hash/);
    }
  });
});

describe('a write that dies before the file has its name', () => {
  it('leaves nothing under the name, and the next write succeeds', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blobs-'));
    directories.push(directory);
    const store = fsBlobStore(directory);
    vi.mocked(fsPromises.rename).mockRejectedValueOnce(new Error('power cut'));
    await expect(store.put(data)).rejects.toThrow('power cut');
    expect(await store.has(hash)).toBe(false);
    expect(await readdir(join(directory, 'blobs', hash.slice(0, 2)))).toEqual([]);
    await store.put(data);
    expect(new Uint8Array(await readFile(join(directory, key)))).toEqual(data);
  });

  it('writes again over a file cut short', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blobs-'));
    directories.push(directory);
    const store = fsBlobStore(directory);
    await store.put(data);
    await writeFile(join(directory, key), 'sh');
    await store.put(data);
    expect(new Uint8Array(await store.get(hash))).toEqual(data);
  });
});
