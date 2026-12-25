/** Holds stored bytes for the row about to name them. */
import type { Db } from '../db/client.ts';
import type { BlobStore } from './index.ts';

/**
 * Holds the row of bytes already stored, until the transaction ends: the sweep leaves them.
 * One that was dropping them meanwhile is over by then, so they are stored again.
 */
export async function holdBlob(
  trx: Db,
  blobs: BlobStore,
  { sha256, size }: { sha256: string; size: number },
  bytes: Uint8Array,
): Promise<void> {
  await trx
    .insertInto('blobs')
    .values({ sha256, size, unused_since: null })
    .onConflict((conflict) => conflict.column('sha256').doUpdateSet({ unused_since: null }))
    .execute();
  if (!(await blobs.has(sha256))) await blobs.put(bytes);
}
