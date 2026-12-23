import { endSessions } from '../auth/sessions.ts';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';

export async function sessionsEnd(db: Db, ownerId: string, log: Log): Promise<number> {
  log.info(`signed out of ${await endSessions(db, ownerId)} session(s)`);
  return 0;
}
