import type { ObjectStore } from '@jodmai/providers/types';
import { type BlobStore, blobPath, hashOf, verified } from './index.ts';

/** Blobs in S3-compatible storage. An object PUT is whole or absent, so no temporary name. */
export function objectBlobStore(objects: ObjectStore, prefix: string): BlobStore {
  const key = (sha256: string) => prefix + blobPath(sha256);
  const has = async (sha256: string) => {
    const name = key(sha256);
    return (await objects.list(name, 1))[0]?.key === name;
  };
  return {
    has,
    async put(bytes) {
      const sha256 = hashOf(bytes);
      if (!(await has(sha256))) await objects.put(key(sha256), bytes);
      return { sha256, size: bytes.length };
    },
    async get(sha256) {
      const found = await objects.get(key(sha256));
      if (!found) throw new Error(`no blob ${sha256}`);
      return verified(sha256, found.bytes);
    },
    async delete(sha256) {
      await objects.delete(key(sha256));
    },
  };
}
