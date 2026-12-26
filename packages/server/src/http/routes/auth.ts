import { isIP, isIPv6 } from 'node:net';
import { type Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { passkeys } from '../../auth/passkeys.ts';
import { forgetOldAttempts, giveBack, takeAttempt } from '../../auth/rate-limit.ts';
import {
  createSession,
  dropReplaced,
  endSession,
  endSessions,
  forgetDetached,
  listDevices,
  noteRemoved,
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  useRecoveryLink,
  wasEnded,
} from '../../auth/sessions.ts';
import { claim, isClaimed, sameCode } from '../../auth/setup.ts';
import type { Deps } from '../../deps.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';
import { clearSessionCookie, sendSessionCookie } from '../session-cookie.ts';

const userName = (value: unknown): string | null => {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= 100 && !/\p{Cc}/u.test(name) ? name : null;
};
/** Adding a passkey needs a sign-in this recent: an old stolen session cannot plant one. */
const FRESH = 10 * 60_000;

export function authRoutes(deps: Deps): Hono<Env> {
  const { db, config, clock, log } = deps;
  const webauthn = passkeys(db, config.appUrl, config.appKey, clock);
  const routes = new Hono<Env>();
  let warned = false;

  /**
   * The address attempts are counted against. A header is believed only on a connection
   * from the configured proxy, which appends the address it saw: whatever stands before
   * that came from the client.
   */
  const client = (c: Context<Env>): string => {
    const peer = c.env?.incoming?.socket.remoteAddress ?? 'unknown';
    const proxy = config.trustedProxy;
    if (proxy && isIP(peer) && proxy.peers.check(peer, isIPv6(peer) ? 'ipv6' : 'ipv4')) {
      return c.req.header(proxy.header)?.split(',').at(-1)?.trim() || peer;
    }
    if (!proxy && !warned && c.req.header('x-forwarded-for')) {
      warned = true;
      log.info(
        'requests carry X-Forwarded-For: behind a proxy, set TRUSTED_PROXY and ' +
          'TRUSTED_PROXY_HEADER, or all clients share one attempt limit',
      );
    }
    return peer;
  };
  const tooMany = (c: Context<Env>) =>
    c.json({ error: 'too many attempts, try again in 15 minutes' }, 429);
  const refused = (c: Context<Env>) => c.json({ error: 'not accepted' }, 403);

  const signIn = async (c: Context<Env>, userId: string, passkeyId: string | null) => {
    const userAgent = c.req.header('user-agent') ?? '';
    const before = getCookie(c, SESSION_COOKIE);
    if (before) await dropReplaced(db, before);
    const token = await createSession(db, userId, userAgent, clock(), passkeyId);
    sendSessionCookie(c, token, SESSION_MAX_AGE);
    await forgetOldAttempts(db, clock());
    return c.json({ ok: true });
  };

  /**
   * For what cannot be guessed, a passkey's signature or a link's token: a right one is
   * always honoured, so that nobody else's failures can keep the owner out. Failures are
   * counted and, past the limit, answered with 429.
   */
  const unguessable = async <T>(c: Context<Env>, kind: string, check: () => Promise<T | null>) => {
    const attempt = await takeAttempt(db, `${kind}:${client(c)}`, clock());
    const found = await check();
    if (found !== null) {
      await giveBack(db, attempt);
      return { found };
    }
    return { response: attempt === null ? tooMany(c) : refused(c) };
  };

  /**
   * Setup answers only while nobody owns the server, and only to the code, which can be
   * guessed: past the limit it is not even looked at.
   */
  const setup = async (c: Context<Env>, code: unknown) => {
    const attempt = await takeAttempt(db, `setup:${client(c)}`, clock());
    if (attempt === null) return tooMany(c);
    if ((await isClaimed(db)) || !sameCode(deps.setupCode, code)) return refused(c);
    await giveBack(db, attempt);
    return null;
  };

  // `guided`: mail is not set up by the environment, so the app goes on to set it up.
  routes.get('/setup/state', async (c) =>
    c.json({ claimed: await isClaimed(db), guided: !config.mail }),
  );

  routes.post('/setup/register/options', async (c) => {
    const { code, name } = await jsonBody(c);
    return (
      (await setup(c, code)) ??
      c.json(await webauthn.registrationOptions(userName(name) ?? 'owner'))
    );
  });

  routes.post('/setup/register/verify', async (c) => {
    const { code, name, response } = await jsonBody(c);
    const rejected = await setup(c, code);
    if (rejected) return rejected;
    const owner = userName(name);
    if (!owner) return c.json({ error: 'a name of 1 to 100 characters is needed' }, 400);
    const passkey = await webauthn.verifyRegistration(response);
    const userId = passkey && (await claim(db, owner, passkey));
    return userId ? signIn(c, userId, passkey.id) : refused(c);
  });

  routes.post('/auth/passkey/options', async (c) => c.json(await webauthn.authenticationOptions()));

  routes.post('/auth/passkey/verify', async (c) => {
    const { response } = await jsonBody(c);
    const result = await unguessable(c, 'passkey', async () => {
      const id = (response as { id?: unknown } | null | undefined)?.id;
      const stored =
        typeof id === 'string'
          ? await db.selectFrom('passkeys').selectAll().where('id', '=', id).executeTakeFirst()
          : undefined;
      const counter = stored ? await webauthn.verifyAuthentication(response, stored) : null;
      return stored && counter !== null ? { ...stored, counter } : null;
    });
    if (!result.found) return result.response;
    const { id, user_id, counter } = result.found;
    await db
      .updateTable('passkeys')
      .set({ counter, last_used_at: clock() })
      .where('id', '=', id)
      .execute();
    return signIn(c, user_id, id);
  });

  routes.post('/auth/recover', async (c) => {
    const { token } = await jsonBody(c);
    const result = await unguessable(c, 'recover', async () =>
      typeof token === 'string' ? useRecoveryLink(db, token, clock()) : null,
    );
    return result.found ? signIn(c, result.found, null) : result.response;
  });

  routes.post('/auth/logout', async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) await endSession(db, token);
    clearSessionCookie(c);
    // Pictures fetched from elsewhere would otherwise stay in the browser's cache for a day.
    c.header('Clear-Site-Data', '"cache"');
    return c.body(null, 204);
  });

  routes.get('/me', (c) => c.json(c.var.user));

  routes.get('/sessions', async (c) =>
    c.json(await listDevices(db, c.var.user.id, c.var.session.hash, clock())),
  );

  routes.post('/sessions/end-others', async (c) => {
    await endSessions(db, c.var.user.id, clock(), { but: c.var.session.hash });
    await forgetDetached(db, c.var.user.id);
    return c.body(null, 204);
  });

  routes.post('/sessions/:id/end', async (c) => {
    const id = c.req.param('id');
    // Not this one: a device signs itself out, and removes what it has as it does.
    const which = { id, but: c.var.session.hash };
    const ended = isId(id) ? await endSessions(db, c.var.user.id, clock(), which) : 0;
    return ended > 0 ? c.body(null, 204) : c.json({ error: 'not found' }, 404);
  });

  routes.patch('/sessions/current', async (c) => {
    const { keeps } = await jsonBody(c);
    if (typeof keeps !== 'boolean') return c.json({ error: 'bad request' }, 400);
    await db
      .updateTable('sessions')
      .set({ keeps })
      .where('token_hash', '=', c.var.session.hash)
      .execute();
    return c.body(null, 204);
  });

  // Open to a sign-in that was ended: it is all such a device may still say.
  routes.post('/sessions/forgotten', async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token && (await wasEnded(db, token))) {
      await noteRemoved(db, token, clock());
      clearSessionCookie(c);
      // Pictures fetched from elsewhere go from the browser's cache too.
      c.header('Clear-Site-Data', '"cache"');
    }
    return c.body(null, 204);
  });

  const stale = (c: Context<Env>) =>
    clock().getTime() - c.var.session.createdAt.getTime() > FRESH
      ? c.json({ error: 'sign in again to add a passkey' }, 403)
      : null;

  routes.post('/passkeys/register/options', async (c) => {
    const rejected = stale(c);
    if (rejected) return rejected;
    const known = await db
      .selectFrom('passkeys')
      .select('id')
      .where('user_id', '=', c.var.user.id)
      .execute();
    return c.json(
      await webauthn.registrationOptions(
        c.var.user.name,
        known.map((passkey) => passkey.id),
      ),
    );
  });

  routes.post('/passkeys/register/verify', async (c) => {
    const rejected = stale(c);
    if (rejected) return rejected;
    const { response } = await jsonBody(c);
    const passkey = await webauthn.verifyRegistration(response);
    if (!passkey) return refused(c);
    await db
      .insertInto('passkeys')
      .values({ ...passkey, user_id: c.var.user.id, last_used_at: null })
      .execute();
    return c.body(null, 204);
  });

  return routes;
}
