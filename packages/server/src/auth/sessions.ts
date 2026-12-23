/** Sessions and recovery links: random tokens, of which only the hash is kept. */
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/client.ts';
import type { Role } from '../db/schema.ts';

export const SESSION_COOKIE = '__Host-session';
const DAY = 24 * 60 * 60_000;
export const SESSION_LIFETIME = 30 * DAY;
const LINK_LIFETIME = 10 * 60_000;

export type User = { id: string; name: string; role: Role };

const newToken = () => randomBytes(32).toString('base64url');
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createSession(db: Db, userId: string, userAgent: string, now: Date) {
  const token = newToken();
  await db
    .insertInto('sessions')
    .values({
      token_hash: hash(token),
      user_id: userId,
      created_at: now,
      last_seen_at: now,
      expires_at: new Date(now.getTime() + SESSION_LIFETIME),
      user_agent: userAgent.slice(0, 300),
    })
    .execute();
  return token;
}

/** The signed-in user. Use pushes the end of a session out again, at most once a day. */
export async function findSession(db: Db, token: string, now: Date): Promise<User | null> {
  const token_hash = hash(token);
  const found = await db
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .select(['users.id', 'users.name', 'users.role', 'sessions.last_seen_at'])
    .where('token_hash', '=', token_hash)
    .where('expires_at', '>', now)
    .executeTakeFirst();
  if (!found) return null;
  if (now.getTime() - found.last_seen_at.getTime() >= DAY) {
    await db
      .updateTable('sessions')
      .set({ last_seen_at: now, expires_at: new Date(now.getTime() + SESSION_LIFETIME) })
      .where('token_hash', '=', token_hash)
      .execute();
  }
  return { id: found.id, name: found.name, role: found.role };
}

export async function endSession(db: Db, token: string): Promise<void> {
  await db.deleteFrom('sessions').where('token_hash', '=', hash(token)).execute();
}

/** A link that signs its user in once, within ten minutes. The token stays in the fragment. */
export async function createRecoveryLink(db: Db, userId: string, appUrl: URL, now: Date) {
  const token = newToken();
  await db
    .insertInto('sign_in_links')
    .values({
      token_hash: hash(token),
      user_id: userId,
      expires_at: new Date(now.getTime() + LINK_LIFETIME),
    })
    .execute();
  return `${appUrl.origin}/recover#${token}`;
}

export async function useRecoveryLink(db: Db, token: string, now: Date): Promise<string | null> {
  const used = await db
    .deleteFrom('sign_in_links')
    .where('token_hash', '=', hash(token))
    .where('expires_at', '>', now)
    .returning('user_id')
    .executeTakeFirst();
  return used?.user_id ?? null;
}
