/** Sessions and recovery links: random tokens, of which only the hash is kept. */
import { createHash, randomBytes } from 'node:crypto';
import type { Device } from '@jodmai/core/api';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import type { Role } from '../db/schema.ts';

export const SESSION_COOKIE = '__Host-session';
const DAY = 24 * 60 * 60_000;
/** A session ends after 30 days without use, and after 180 days however much it is used. */
export const SESSION_LIFETIME = 30 * DAY;
/**
 * However much it is used. Its cookie lasts this long too: a device signed out from elsewhere
 * is told so only if it still presents it. Who is signed in is decided here, not by the cookie.
 */
export const SESSION_MAX_AGE = 180 * DAY;
const LINK_LIFETIME = 10 * 60_000;

export type User = { id: string; name: string; role: Role };
/**
 * How a device signed in. A passkey is the owner himself; a recovery link stands in for a lost
 * one; single sign-on lets him read and write, and changes nothing about who may get in.
 */
export type SignedInBy = 'passkey' | 'recovery' | 'oidc';

/** The session a request came with: its stored hash, when it began and how. */
export type Session = { hash: string; createdAt: Date; by: SignedInBy };

const newToken = () => randomBytes(32).toString('base64url');
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createSession(
  db: Db,
  userId: string,
  userAgent: string,
  now: Date,
  passkeyId: string | null,
  oidcIdentityId: string | null = null,
) {
  const token = newToken();
  // What ran out is cleared away. What was ended from elsewhere stays to be shown, until no
  // browser can still hold it.
  const forgotten = new Date(now.getTime() - SESSION_MAX_AGE);
  // A device stays subscribed to pushes when its sign-in merely runs out.
  await db
    .updateTable('push_subscriptions')
    .set({ session_hash: null })
    .where('session_hash', 'in', (eb) =>
      eb.selectFrom('sessions').select('token_hash').where('expires_at', '<=', now),
    )
    .execute();
  await db
    .deleteFrom('sessions')
    .where((eb) =>
      eb.or([
        eb.and([eb('ended_at', 'is', null), eb('expires_at', '<=', now)]),
        eb('ended_at', '<=', forgotten),
      ]),
    )
    .execute();
  await db
    .insertInto('sessions')
    .values({
      token_hash: hash(token),
      user_id: userId,
      passkey_id: passkeyId,
      ...(oidcIdentityId && { via_oidc: true, oidc_identity_id: oidcIdentityId }),
      created_at: now,
      last_seen_at: now,
      expires_at: new Date(now.getTime() + SESSION_LIFETIME),
      user_agent: userAgent.slice(0, 300),
    })
    .execute();
  return token;
}

/** Use of a session is noted, and its end moved out, at most this often. */
const RENEW_AFTER = 60 * 60_000;

/** Whether the token still signs anybody in. Unlike `findSession`, it renews nothing. */
export async function sessionLives(db: Db, token: string, now: Date): Promise<boolean> {
  const found = await db
    .selectFrom('sessions')
    .select('user_id')
    .where('token_hash', '=', hash(token))
    .where('expires_at', '>', now)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  return found !== undefined;
}

/** The signed-in user. A use moves the end of the session on. */
export async function findSession(
  db: Db,
  token: string,
  now: Date,
): Promise<{ user: User; session: Session } | null> {
  const token_hash = hash(token);
  const found = await db
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .select([
      'users.id',
      'users.name',
      'users.role',
      'sessions.last_seen_at',
      'sessions.created_at',
      'sessions.passkey_id',
      'sessions.via_oidc',
    ])
    .where('token_hash', '=', token_hash)
    .where('expires_at', '>', now)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  if (!found) return null;
  if (now.getTime() - found.last_seen_at.getTime() >= RENEW_AFTER) {
    const latest = found.created_at.getTime() + SESSION_MAX_AGE;
    const renewedUntil = new Date(Math.min(now.getTime() + SESSION_LIFETIME, latest));
    await db
      .updateTable('sessions')
      .set({ last_seen_at: now, expires_at: renewedUntil })
      .where('token_hash', '=', token_hash)
      .execute();
  }
  return {
    user: { id: found.id, name: found.name, role: found.role },
    session: {
      hash: token_hash,
      createdAt: found.created_at,
      by: found.via_oidc ? 'oidc' : found.passkey_id ? 'passkey' : 'recovery',
    },
  };
}

/**
 * Forgets the devices whose sign-in only ran out. Ending sign-ins is for a lost device,
 * which may be one of them; the others subscribe again when next opened.
 */
export async function forgetDetached(db: Db, userId: string): Promise<void> {
  await db
    .deleteFrom('push_subscriptions')
    .where('owner_id', '=', userId)
    .where('session_hash', 'is', null)
    .execute();
}

export async function endSession(db: Db, token: string): Promise<void> {
  await db.deleteFrom('sessions').where('token_hash', '=', hash(token)).execute();
}

/**
 * The earlier sign-in of a browser that signs in again goes: it would be listed as a device
 * that never says what became of its mail. The browser stays subscribed to pushes.
 */
export async function dropReplaced(db: Db, token: string): Promise<void> {
  await db
    .updateTable('push_subscriptions')
    .set({ session_hash: null })
    .where('session_hash', '=', hash(token))
    .execute();
  await endSession(db, token);
}

/** Which sign-ins: all but one, or one. */
type Ending = { but?: string; id?: string };

/** Whether any sign-in among these, still standing, began without a sign-on provider. */
export async function holdsOwnSignIn(
  db: Db,
  userId: string,
  now: Date,
  which: Ending,
): Promise<boolean> {
  let own = db
    .selectFrom('sessions')
    .select('id')
    .where('user_id', '=', userId)
    .where('ended_at', 'is', null)
    .where('expires_at', '>', now)
    .where('via_oidc', '=', false);
  if (which.but) own = own.where('token_hash', '!=', which.but);
  if (which.id) own = own.where('id', '=', which.id);
  return !!(await own.limit(1).executeTakeFirst());
}

/**
 * Signs devices out from elsewhere: all of a user's, or those `which` names. Each is told of
 * no more mail, and is remembered as ended, not yet known to have removed what it kept.
 */
export async function endSessions(
  db: Db,
  userId: string,
  now: Date,
  which: Ending & { passkeyId?: string; oidcIdentityId?: string; viaOidc?: true } = {},
): Promise<number> {
  // Signing a device out must hold although its browser is still signed in at the provider.
  if (!which.oidcIdentityId) {
    await db.updateTable('users').set({ sso_after: now }).where('id', '=', userId).execute();
  }
  let ending = db
    .updateTable('sessions')
    // It outlives its passkey, which would take it along.
    .set({ ended_at: now, passkey_id: null })
    .where('user_id', '=', userId)
    .where('ended_at', 'is', null);
  if (which.but) ending = ending.where('token_hash', '!=', which.but);
  if (which.id) ending = ending.where('id', '=', which.id);
  if (which.passkeyId) ending = ending.where('passkey_id', '=', which.passkeyId);
  if (which.viaOidc) ending = ending.where('via_oidc', '=', true);
  if (which.oidcIdentityId) {
    ending = ending.where('oidc_identity_id', '=', which.oidcIdentityId);
  }
  const ended = await ending.returning('token_hash').execute();
  if (ended.length > 0) {
    await db
      .deleteFrom('push_subscriptions')
      .where(
        'session_hash',
        'in',
        ended.map((one) => one.token_hash),
      )
      .execute();
  }
  return ended.length;
}

/** Whether the token signed a device in that was since signed out from elsewhere. */
export async function wasEnded(db: Db, token: string): Promise<boolean> {
  const found = await db
    .selectFrom('sessions')
    .select('id')
    .where('token_hash', '=', hash(token))
    .where('ended_at', 'is not', null)
    .executeTakeFirst();
  return found !== undefined;
}

/** A device signed out from elsewhere says that it holds none of the mail any more. */
export async function noteRemoved(db: Db, token: string, now: Date): Promise<void> {
  await db
    .updateTable('sessions')
    .set({ removed_at: now })
    .where('token_hash', '=', hash(token))
    .where('ended_at', 'is not', null)
    .where('removed_at', 'is', null)
    .execute();
}

/** How many of the devices that were signed out are shown. */
const ENDED_SHOWN = 20;

/** A user's devices: those signed in, this one first, then those signed out from elsewhere. */
export async function listDevices(
  db: Db,
  userId: string,
  current: string,
  now: Date,
): Promise<Device[]> {
  const rows = await db
    .selectFrom('sessions')
    .selectAll()
    .where('user_id', '=', userId)
    .where((eb) => eb.or([eb('ended_at', 'is not', null), eb('expires_at', '>', now)]))
    .orderBy(sql`ended_at is not null`)
    .orderBy(sql`token_hash = ${current}`, 'desc')
    .orderBy('ended_at', 'desc')
    .orderBy('last_seen_at', 'desc')
    .execute();
  let ended = 0;
  return rows
    .filter((row) => row.ended_at === null || ++ended <= ENDED_SHOWN)
    .map((row) => ({
      id: row.id,
      current: row.token_hash === current,
      agent: row.user_agent,
      lastSeen: row.last_seen_at.toISOString(),
      ended: row.ended_at?.toISOString() ?? null,
      removed: row.removed_at?.toISOString() ?? null,
      keeps: row.keeps,
    }));
}

/** A link that signs its user in once, within ten minutes. The token stays in the fragment. */
export async function createRecoveryLink(db: Db, userId: string, appUrl: URL, now: Date) {
  const token = newToken();
  await db.deleteFrom('sign_in_links').where('expires_at', '<=', now).execute();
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

/**
 * Spends a link and returns its user. A device may be lost: every other session and link
 * of that user ends with it.
 */
export async function useRecoveryLink(db: Db, token: string, now: Date): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    const used = await trx
      .deleteFrom('sign_in_links')
      .where('token_hash', '=', hash(token))
      .where('expires_at', '>', now)
      .returning('user_id')
      .executeTakeFirst();
    if (!used) return null;
    await trx.deleteFrom('sign_in_links').where('user_id', '=', used.user_id).execute();
    await endSessions(trx, used.user_id, now);
    await forgetDetached(trx, used.user_id);
    return used.user_id;
  });
}

/**
 * Single sign-on switched off, or pointed at another provider: what it let in goes. Signing in
 * with a passkey is as before.
 */
export async function endSingleSignOn(db: Db, now: Date, keepIssuer?: string): Promise<void> {
  let gone = db
    .selectFrom('sessions')
    .leftJoin('oidc_identities as i', 'i.id', 'sessions.oidc_identity_id')
    .select(['sessions.id', 'sessions.user_id'])
    .where('sessions.via_oidc', '=', true)
    .where('sessions.ended_at', 'is', null);
  if (keepIssuer) {
    gone = gone.where((eb) =>
      eb.or([eb('i.issuer', 'is', null), eb('i.issuer', '!=', keepIssuer)]),
    );
  }
  for (const one of await gone.execute()) {
    await endSessions(db, one.user_id, now, { id: one.id });
  }
}
