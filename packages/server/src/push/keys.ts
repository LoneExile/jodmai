/**
 * The server's own Web Push (VAPID) keys: made once and kept in the database, the private
 * half sealed with the application key, so that a copy of the database alone cannot push.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { generateVAPIDKeys } from 'web-push';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';

export type VapidKeys = { publicKey: string; privateKey: string };

const CONTEXT = Buffer.from('jodmai push key');

function seal(appKey: Uint8Array, text: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', appKey, iv).setAAD(CONTEXT);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]);
}

function open(appKey: Uint8Array, sealed: Buffer): string | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', appKey, sealed.subarray(0, 12))
      .setAAD(CONTEXT)
      .setAuthTag(sealed.subarray(-16));
    return decipher.update(sealed.subarray(12, -16), undefined, 'utf8') + decipher.final('utf8');
  } catch {
    return null;
  }
}

export async function vapidKeys(db: Db, appKey: Uint8Array, log: Log): Promise<VapidKeys> {
  return db.transaction().execute(async (trx) => {
    const stored = await trx.selectFrom('push_keys').selectAll().forUpdate().executeTakeFirst();
    const opened = stored && open(appKey, stored.private_key);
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
      .values({ public_key: made.publicKey, private_key: seal(appKey, made.privateKey) })
      .execute();
    return made;
  });
}
