/**
 * The server's own Web Push (VAPID) keys: made once and kept in the database, the private
 * half sealed with the application key, so that a copy of the database alone cannot push.
 */
import { generateVAPIDKeys } from 'web-push';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';
import { seal, unseal } from '../secrets.ts';

export type VapidKeys = { publicKey: string; privateKey: string };

const CONTEXT = 'jodmai push key';

export async function vapidKeys(db: Db, appKey: Uint8Array, log: Log): Promise<VapidKeys> {
  return db.transaction().execute(async (trx) => {
    const stored = await trx.selectFrom('push_keys').selectAll().forUpdate().executeTakeFirst();
    const opened = stored && unseal(appKey, CONTEXT, stored.private_key);
    if (stored && opened) return { publicKey: stored.public_key, privateKey: opened };
    if (stored) {
      // Devices subscribed to the old key cannot be reached with another: they start over.
      log.error('the push key was sealed with another APP_KEY; making a new one');
      await trx.deleteFrom('push_keys').execute();
      await trx.deleteFrom('push_subscriptions').execute();
    }
    const made = generateVAPIDKeys();
    await trx
      .insertInto('push_keys')
      .values({ public_key: made.publicKey, private_key: seal(appKey, CONTEXT, made.privateKey) })
      .execute();
    return made;
  });
}
