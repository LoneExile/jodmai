import { STILL_HELD } from '@jodmai/core/api';
import { endSessions, forgetDetached } from '../auth/sessions.ts';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';

export async function passkeyList(db: Db, ownerId: string, log: Log): Promise<number> {
  const passkeys = await db
    .selectFrom('passkeys')
    .select(['id', 'name', 'created_at', 'last_used_at'])
    .where('user_id', '=', ownerId)
    .orderBy('created_at')
    .execute();
  for (const passkey of passkeys) {
    const used = passkey.last_used_at?.toISOString() ?? 'never';
    log.info(
      `${passkey.id}  ${passkey.name}, added ${passkey.created_at.toISOString()}, used ${used}`,
    );
  }
  return 0;
}

/** Forgets a passkey, for a lost device; the sessions it started end with it. */
export async function passkeyRemove(
  db: Db,
  ownerId: string,
  id: string,
  log: Log,
): Promise<number> {
  const ended = await db.transaction().execute(async (trx) => {
    // Its sign-ins first: with the passkey gone they would be gone without a trace.
    const count = await endSessions(trx, ownerId, new Date(), { passkeyId: id });
    const { numDeletedRows } = await trx
      .deleteFrom('passkeys')
      .where('user_id', '=', ownerId)
      .where('id', '=', id)
      .executeTakeFirst();
    return numDeletedRows === 0n ? null : count;
  });
  if (ended === null) {
    log.error('no such passkey; see: jodmai passkey list');
    return 1;
  }
  await forgetDetached(db, ownerId);
  log.info('the passkey is removed and its sessions have ended');
  if (ended > 0) log.info(STILL_HELD);
  return 0;
}
