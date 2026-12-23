/** The first run: whoever can read the server's log may claim it, once. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/client.ts';
import type { NewPasskey } from './passkeys.ts';

// No I, L, O or U: the code is read off a log and typed.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function generateSetupCode(): string {
  const characters = Array.from(randomBytes(12), (byte) => ALPHABET[byte % 32]).join('');
  return characters.replace(/(.{4})(?=.)/g, '$1-');
}

const digest = (code: string) =>
  createHash('sha256').update(code.replace(/[\s-]/g, '').toUpperCase()).digest();

export function sameCode(expected: string | null, given: unknown): boolean {
  return (
    expected !== null &&
    typeof given === 'string' &&
    timingSafeEqual(digest(expected), digest(given))
  );
}

export async function isClaimed(db: Db): Promise<boolean> {
  return (await db.selectFrom('users').select('id').limit(1).executeTakeFirst()) !== undefined;
}

/** Creates the owner with their first passkey; null when someone else was first. */
export async function claim(db: Db, name: string, passkey: NewPasskey): Promise<string | null> {
  try {
    return await db.transaction().execute(async (trx) => {
      const { id } = await trx
        .insertInto('users')
        .values({ name, role: 'owner' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('passkeys')
        .values({ ...passkey, user_id: id, last_used_at: null })
        .execute();
      return id;
    });
  } catch (error) {
    // The unique index on the owner role.
    if ((error as { constraint?: string }).constraint === 'users_one_owner') return null;
    throw error;
  }
}
