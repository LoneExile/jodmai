import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { passkeys } from '../../auth/passkeys.ts';
import { attemptLimiter } from '../../auth/rate-limit.ts';
import {
  createSession,
  endSession,
  SESSION_COOKIE,
  SESSION_LIFETIME,
  useRecoveryLink,
} from '../../auth/sessions.ts';
import { claim, isClaimed, sameCode } from '../../auth/setup.ts';
import type { Deps } from '../../deps.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';

const COOKIE = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const;
const userName = (value: unknown): string | null => {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= 100 ? name : null;
};

export function authRoutes(deps: Deps): Hono<Env> {
  const { db, config, clock } = deps;
  const webauthn = passkeys(config.appUrl, clock);
  const attempts = attemptLimiter(clock);
  const routes = new Hono<Env>();

  /** The address a failed attempt is counted against. */
  const client = (c: Context<Env>): string => {
    const header = config.trustedProxyHeader && c.req.header(config.trustedProxyHeader);
    // A proxy appends the address it saw; whatever stands before it came from the client.
    if (header) return header.split(',').at(-1)?.trim() ?? '';
    return c.env?.incoming?.socket.remoteAddress ?? 'unknown';
  };
  const tooMany = (c: Context<Env>) =>
    c.json({ error: 'too many attempts, try again in 15 minutes' }, 429);
  const refuse = (c: Context<Env>) => {
    attempts.failed(client(c));
    return c.json({ error: 'not accepted' }, 403);
  };

  const signIn = async (c: Context<Env>, userId: string) => {
    const token = await createSession(db, userId, c.req.header('user-agent') ?? '', clock());
    setCookie(c, SESSION_COOKIE, token, { ...COOKIE, maxAge: SESSION_LIFETIME / 1000 });
    return c.json({ ok: true });
  };

  /** Setup answers only while nobody owns the server, and only to the code. */
  const setup = async (c: Context<Env>, code: unknown) => {
    if (attempts.blocked(client(c))) return tooMany(c);
    if ((await isClaimed(db)) || !sameCode(deps.setupCode, code)) return refuse(c);
    return null;
  };

  routes.get('/setup/state', async (c) => c.json({ claimed: await isClaimed(db) }));

  routes.post('/setup/register/options', async (c) => {
    const { code, name } = await jsonBody(c);
    return (
      (await setup(c, code)) ??
      c.json(await webauthn.registrationOptions(userName(name) ?? 'owner'))
    );
  });

  routes.post('/setup/register/verify', async (c) => {
    const { code, name, response } = await jsonBody(c);
    const refused = await setup(c, code);
    if (refused) return refused;
    const owner = userName(name);
    if (!owner) return c.json({ error: 'a name of 1 to 100 characters is needed' }, 400);
    const passkey = await webauthn.verifyRegistration(response);
    const userId = passkey && (await claim(db, owner, passkey));
    return userId ? signIn(c, userId) : refuse(c);
  });

  routes.post('/auth/passkey/options', async (c) => {
    if (attempts.blocked(client(c))) return tooMany(c);
    return c.json(await webauthn.authenticationOptions());
  });

  routes.post('/auth/passkey/verify', async (c) => {
    if (attempts.blocked(client(c))) return tooMany(c);
    const { response } = await jsonBody(c);
    const id = (response as { id?: unknown } | null | undefined)?.id;
    const stored =
      typeof id === 'string'
        ? await db.selectFrom('passkeys').selectAll().where('id', '=', id).executeTakeFirst()
        : undefined;
    const counter = stored ? await webauthn.verifyAuthentication(response, stored) : null;
    if (!stored || counter === null) return refuse(c);
    await db
      .updateTable('passkeys')
      .set({ counter, last_used_at: clock() })
      .where('id', '=', stored.id)
      .execute();
    return signIn(c, stored.user_id);
  });

  routes.post('/auth/recover', async (c) => {
    if (attempts.blocked(client(c))) return tooMany(c);
    const { token } = await jsonBody(c);
    const userId = typeof token === 'string' ? await useRecoveryLink(db, token, clock()) : null;
    return userId ? signIn(c, userId) : refuse(c);
  });

  routes.post('/auth/logout', async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) await endSession(db, token);
    deleteCookie(c, SESSION_COOKIE, COOKIE);
    return c.body(null, 204);
  });

  routes.get('/me', (c) => c.json(c.var.user));

  routes.post('/passkeys/register/options', async (c) => {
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
    const { response } = await jsonBody(c);
    const passkey = await webauthn.verifyRegistration(response);
    if (!passkey) return c.json({ error: 'not accepted' }, 403);
    await db
      .insertInto('passkeys')
      .values({ ...passkey, user_id: c.var.user.id, last_used_at: null })
      .execute();
    return c.body(null, 204);
  });

  return routes;
}
