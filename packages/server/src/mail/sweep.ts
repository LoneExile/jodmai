/**
 * Drops the bytes of purged mail, a month after they were last part of a message: until then
 * a mistake can still be undone from a backup of the database alone.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import { fault } from '../ingest/derived.ts';
import type { Log } from '../log.ts';

const KEEP_MS = 30 * 24 * 60 * 60_000;
const PAUSE_MS = 60 * 60_000;

export type SweepDeps = { db: Db; blobs: BlobStore; log: Log; clock: () => Date };

export async function sweepBlobs({ db, blobs, clock, log }: SweepDeps): Promise<number> {
  const before = new Date(clock().getTime() - KEEP_MS);
  const due = await db
    .selectFrom('blobs')
    .select('sha256')
    .where('unused_since', '<', before)
    .execute();
  let dropped = 0;
  for (const { sha256 } of due) {
    // One file that cannot be dropped must not keep the ones after it.
    try {
      await db.transaction().execute(async (trx) => {
        // Held until the file is gone: a mail taken in meanwhile waits, then writes it anew.
        const { rows } = await sql<{ used: boolean }>`
          select exists (select 1 from messages m where m.blob = b.sha256)
              or exists (select 1 from deliveries d
                         where d.blob = b.sha256 and d.state <> 'indexed')
              or exists (select 1 from outbox o
                         where o.blob = b.sha256 and o.state not in ('sent', 'cancelled'))
              or exists (select 1 from draft_files f where f.blob = b.sha256) as used
            from blobs b where b.sha256 = ${sha256} and b.unused_since < ${before}
            for update
        `.execute(trx);
        if (!rows[0]) return;
        if (!rows[0].used) {
          await blobs.delete(sha256);
          dropped++;
        }
        await trx
          .updateTable('blobs')
          .set({ unused_since: null })
          .where('sha256', '=', sha256)
          .execute();
      });
    } catch (error) {
      log.error(`dropping an unused file failed: ${fault(error)}`);
    }
  }
  return dropped;
}

export async function runSweep(deps: SweepDeps, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      await sweepBlobs(deps);
    } catch (error) {
      deps.log.error(`dropping unused files failed: ${fault(error)}`);
    }
    await sleep(PAUSE_MS, undefined, { signal }).catch(() => {});
  }
}
