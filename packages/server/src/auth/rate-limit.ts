/**
 * Ten counted attempts in 15 minutes, per key. An attempt is counted before anything is
 * checked, one request at a time for its key, so a burst cannot slip past; one that
 * succeeds is given back.
 */
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';

const WINDOW = 15 * 60_000;
const LIMIT = 10;

/** The attempt's id, or null when the key has none left. */
export async function takeAttempt(db: Db, key: string, now: Date): Promise<number | null> {
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext(${key}))`.execute(trx);
    const since = new Date(now.getTime() - WINDOW);
    await trx.deleteFrom('auth_attempts').where('key', '=', key).where('at', '<=', since).execute();
    const { count } = await trx
      .selectFrom('auth_attempts')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('key', '=', key)
      .executeTakeFirstOrThrow();
    if (count >= LIMIT) return null;
    const { id } = await trx
      .insertInto('auth_attempts')
      .values({ key, at: now })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  });
}

export async function giveBack(db: Db, attempt: number | null): Promise<void> {
  if (attempt !== null) await db.deleteFrom('auth_attempts').where('id', '=', attempt).execute();
}

/** Forgets attempts of keys that stopped trying. */
export async function forgetOldAttempts(db: Db, now: Date): Promise<void> {
  const since = new Date(now.getTime() - WINDOW);
  await db.deleteFrom('auth_attempts').where('at', '<=', since).execute();
}
