import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { findSession, SESSION_COOKIE } from '../auth/sessions.ts';
import type { Deps } from '../deps.ts';
import type { Env } from './env.ts';

/** Sets `c.var.user`, or answers 401. */
export const requireUser = ({ db, clock }: Deps) =>
  createMiddleware<Env>(async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    const user = token ? await findSession(db, token, clock()) : null;
    if (!user) return c.json({ error: 'sign in first' }, 401);
    c.set('user', user);
    await next();
  });
