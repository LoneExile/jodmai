import { createRecoveryLink } from '../auth/sessions.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';

/** Prints a link that signs the owner in once, for when their passkey is gone. */
export async function recover(db: Db, config: Config, ownerId: string, log: Log): Promise<number> {
  const link = await createRecoveryLink(db, ownerId, config.appUrl, new Date());
  log.info(`open this within 10 minutes; it works once:\n${link}`);
  return 0;
}
