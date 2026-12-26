import { STILL_HELD } from '@jodmai/core/api';
import { endSessions, forgetDetached } from '../auth/sessions.ts';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';

export async function sessionsEnd(db: Db, ownerId: string, log: Log): Promise<number> {
  const ended = await endSessions(db, ownerId, new Date());
  await forgetDetached(db, ownerId);
  log.info(`signed out of ${ended} session(s)`);
  if (ended > 0) log.info(STILL_HELD);
  return 0;
}
