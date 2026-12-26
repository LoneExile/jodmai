import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { findSession, SESSION_COOKIE, wasEnded } from '../auth/sessions.ts';
import type { Deps } from '../deps.ts';
import type { Env } from './env.ts';
import { sendSessionCookie } from './session-cookie.ts';

/** Sets `c.var.user` and `c.var.session`, or answers 401. */
export const requireUser = ({ db, clock }: Deps) =>
  createMiddleware<Env>(async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    const now = clock();
    const found = token ? await findSession(db, token, now) : null;
    if (!token || !found) {
      // A device signed out from elsewhere is told so: it has more to remove than one whose
      // sign-in ran out.
      const ended = token !== undefined && (await wasEnded(db, token));
      return c.json({ error: 'sign in first', ...(ended && { ended }) }, 401);
    }
    if (found.renewedUntil) {
      sendSessionCookie(c, token, found.renewedUntil.getTime() - now.getTime());
    }
    c.set('user', found.user);
    c.set('session', found.session);
    await next();
  });
