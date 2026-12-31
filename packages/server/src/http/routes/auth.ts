import { type Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { passkeys } from '../../auth/passkeys.ts';
import { giveBack, takeAttempt } from '../../auth/rate-limit.ts';
import {
  endSession,
  endSessions,
  forgetDetached,
  holdsOwnSignIn,
  listDevices,
  noteRemoved,
  SESSION_COOKIE,
  useRecoveryLink,
  wasEnded,
} from '../../auth/sessions.ts';
import { claim, isClaimed, sameCode } from '../../auth/setup.ts';
import type { Deps } from '../../deps.ts';
import { jsonBody } from '../body.ts';
import { clientAddresses } from '../client-address.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';
import { clearSessionCookie } from '../session-cookie.ts';
import { signBrowserIn } from '../sign-in.ts';

const userName = (value: unknown): string | null => {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= 100 && !/\p{Cc}/u.test(name) ? name : null;
};
/** Adding a passkey needs a sign-in this recent: an old stolen session cannot plant one. */
const FRESH = 10 * 60_000;

export function authRoutes(deps: Deps): Hono<Env> {
  const { db, config, clock } = deps;
  const webauthn = passkeys(db, config.appUrl, config.appKey, clock);
  const routes = new Hono<Env>();

  const client = clientAddresses(deps);
  const tooMany = (c: Context<Env>) =>
    c.json({ error: 'too many attempts, try again in 15 minutes' }, 429);
  const refused = (c: Context<Env>) => c.json({ error: 'not accepted' }, 403);

  const signIn = async (c: Context<Env>, userId: string, passkeyId: string | null) => {
    await signBrowserIn(c, deps, userId, { ...(passkeyId && { passkeyId }) });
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
  // `codeInLog`: no code was given, so the one made at the start was printed there.
  // `sso`: a provider is configured, so signing in through it is offered.
  routes.get('/setup/state', async (c) =>
    c.json({
      claimed: await isClaimed(db),
      guided: !config.mail,
      sso: !!config.oidc,
      codeInLog: !config.setupCode,
    }),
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

  /**
   * A sign-on provider that is broken into must not be able to sign his own devices out, which
   * removes what was written on them and not sent: such a sign-in ends only its own kind.
   */
  const ofItsKind = async (c: Context<Env>, which: { but?: string; id?: string }) => {
    if (c.var.session.by !== 'oidc') return {};
    if (!(await holdsOwnSignIn(db, c.var.user.id, clock(), which)))
      return { viaOidc: true as const };
    const error = 'use your passkey to sign out a device that did not use single sign-on';
    return c.json({ error, fresh: true }, 403);
  };

  routes.post('/sessions/end-others', async (c) => {
    const which = { but: c.var.session.hash };
    const only = await ofItsKind(c, which);
    if (only instanceof Response) return only;
    await endSessions(db, c.var.user.id, clock(), { ...which, ...only });
    // Those left subscribed by sign-ins that ran out are not this one's to drop.
    if (!only.viaOidc) await forgetDetached(db, c.var.user.id);
    return c.body(null, 204);
  });

  routes.post('/sessions/:id/end', async (c) => {
    const id = c.req.param('id');
    // Not this one: a device signs itself out, and removes what it has as it does.
    const which = { id, but: c.var.session.hash };
    if (!isId(id)) return c.json({ error: 'not found' }, 404);
    const only = await ofItsKind(c, which);
    if (only instanceof Response) return only;
    const ended = await endSessions(db, c.var.user.id, clock(), { ...which, ...only });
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

  // A sign-on provider that is broken into must not be able to leave a passkey behind.
  const stale = (c: Context<Env>) =>
    c.var.session.by === 'oidc' || clock().getTime() - c.var.session.createdAt.getTime() > FRESH
      ? c.json({ error: 'sign in again with your passkey to add one', fresh: true }, 403)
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
