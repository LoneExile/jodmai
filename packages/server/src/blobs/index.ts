/** Raw messages and other bytes, named by their SHA-256 and never changed. */
import { createHash } from 'node:crypto';

export interface BlobStore {
  put(bytes: Uint8Array): Promise<{ sha256: string; size: number }>;
  /** @throws {CorruptBlob} when the stored bytes no longer match their name. */
  get(sha256: string): Promise<Uint8Array>;
  has(sha256: string): Promise<boolean>;
  delete(sha256: string): Promise<void>;
}

export class CorruptBlob extends Error {
  override name = 'CorruptBlob';
  constructor(sha256: string) {
    super(`blob ${sha256} no longer holds the bytes it was stored with`);
  }
}

export const hashOf = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

/** `blobs/<aa>/<sha256>`. Anything that is not a hash is refused, so no name leaves the store. */
export function blobPath(sha256: string): string {
  if (!/^[\da-f]{64}$/.test(sha256)) throw new Error('not a blob hash');
  return `blobs/${sha256.slice(0, 2)}/${sha256}`;
}

export function verified(sha256: string, bytes: Uint8Array): Uint8Array {
  if (hashOf(bytes) !== sha256) throw new CorruptBlob(sha256);
  return bytes;
}
