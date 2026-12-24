/**
 * The log of what changed. Its rows are written while the owner's lock is held, so the order
 * of their numbers is the order they became visible: a reader that goes on from the last
 * number it saw misses none.
 */
import type { Db } from '../db/client.ts';

/** More than this at once and the reader is better off loading afresh. */
const MOST = 500;

export type Change = { seq: number; kind: string; ref: string };

export async function latestSeq(db: Db, ownerId: string): Promise<number> {
  const last = await db
    .selectFrom('changes')
    .select('seq')
    .where('owner_id', '=', ownerId)
    .orderBy('seq', 'desc')
    .limit(1)
    .executeTakeFirst();
  return Number(last?.seq ?? 0);
}

/**
 * What changed after `since`. `reload` says that this cannot be told change by change: too
 * much happened, or the number is from before the database was put back from a backup.
 */
export async function changesSince(
  db: Db,
  ownerId: string,
  since: number,
): Promise<{ changes: Change[]; seq: number; reload: boolean }> {
  const rows = await db
    .selectFrom('changes')
    .select(['seq', 'kind', 'ref'])
    .where('owner_id', '=', ownerId)
    .where('seq', '>', since)
    .orderBy('seq')
    .limit(MOST + 1)
    .execute();
  const latest = rows.length > 0 ? null : await latestSeq(db, ownerId);
  if (rows.length > MOST || (latest !== null && latest < since)) {
    return { changes: [], seq: latest ?? (await latestSeq(db, ownerId)), reload: true };
  }
  const changes = rows.map((row) => ({ ...row, seq: Number(row.seq) }));
  return { changes, seq: changes.at(-1)?.seq ?? since, reload: false };
}
