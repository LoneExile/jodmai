/**
 * `GET /api/changes?since=` and `GET /api/events`: what changed, asked for or sent as it
 * happens. Only numbers and ids go out; the page asks for what it shows.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { SESSION_COOKIE, sessionLives } from '../../auth/sessions.ts';
import type { Deps } from '../../deps.ts';
import { changesSince, latestSeq } from '../../mail/changes.ts';
import type { Env } from '../env.ts';

const LOOK_MS = 1000;
/** Short of the two minutes after which proxies close a quiet connection. */
const HEARTBEAT_MS = 25_000;

const number = (value: string | undefined): number | null =>
  value !== undefined && /^\d{1,15}$/.test(value) ? Number(value) : null;

export function eventRoutes({ db, clock, stop, events }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  const look = events?.lookMs ?? LOOK_MS;
  const beat = events?.heartbeatMs ?? HEARTBEAT_MS;

  routes.get('/changes', async (c) => {
    const since = number(c.req.query('since'));
    if (since === null) return c.json({ error: 'since must be a change number' }, 400);
    return c.json(await changesSince(db, c.var.user.id, since));
  });

  routes.get('/events', async (c) => {
    const owner = c.var.user.id;
    // A page that reconnects says how far it got; a new one, how far its lists reach.
    let since =
      number(c.req.header('last-event-id')) ??
      number(c.req.query('since')) ??
      (await latestSeq(db, owner));
    const token = getCookie(c, SESSION_COOKIE) as string;
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      const left = new AbortController();
      stream.onAbort(() => left.abort());
      const signal = stop ? AbortSignal.any([stop, left.signal]) : left.signal;
      // Said at once, so that the page knows the stream is open.
      await stream.write(': open\n\n');
      let quiet = 0;
      while (!signal.aborted) {
        const found = await changesSince(db, owner, since);
        since = found.seq;
        const news = found.reload || found.changes.length > 0;
        if (news || quiet >= beat) {
          // Signed out elsewhere: the stream ends with the session, before it says any more.
          // Not renewed here: only an answer that carries the cookie may do that.
          if (!(await sessionLives(db, token, clock()))) return;
          if (found.reload) {
            await stream.writeSSE({ event: 'reload', id: String(since), data: '' });
          } else if (news) {
            const data = JSON.stringify(found.changes);
            await stream.writeSSE({ event: 'change', id: String(since), data });
          } else {
            await stream.write(': still here\n\n');
          }
          quiet = 0;
        }
        await sleep(look, undefined, { signal }).catch(() => {});
        quiet += look;
      }
    });
  });

  return routes;
}
