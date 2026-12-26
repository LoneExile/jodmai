/** Signing a browser in: the one way every kind of sign-in ends. */
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { forgetOldAttempts } from '../auth/rate-limit.ts';
import { createSession, dropReplaced, SESSION_COOKIE, SESSION_MAX_AGE } from '../auth/sessions.ts';
import type { Deps } from '../deps.ts';
import { sendSessionCookie } from './session-cookie.ts';

export async function signBrowserIn(
  c: Context,
  { db, clock }: Deps,
  userId: string,
  by: { passkeyId?: string; oidcIdentityId?: string } = {},
): Promise<void> {
  const userAgent = c.req.header('user-agent') ?? '';
  const before = getCookie(c, SESSION_COOKIE);
  if (before) await dropReplaced(db, before);
  const token = await createSession(
    db,
    userId,
    userAgent,
    clock(),
    by.passkeyId ?? null,
    by.oidcIdentityId ?? null,
  );
  sendSessionCookie(c, token, SESSION_MAX_AGE);
  await forgetOldAttempts(db, clock());
}
