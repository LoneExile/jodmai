/** The session cookie: written at sign-in, and again whenever use extends the session. */
import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { SESSION_COOKIE } from '../auth/sessions.ts';

const COOKIE = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const;

export const sendSessionCookie = (c: Context, token: string, lifetimeMs: number) =>
  setCookie(c, SESSION_COOKIE, token, { ...COOKIE, maxAge: Math.floor(lifetimeMs / 1000) });

export const clearSessionCookie = (c: Context) => deleteCookie(c, SESSION_COOKIE, COOKIE);
