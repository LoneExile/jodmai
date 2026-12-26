/**
 * Single sign-on: leaving for the provider, coming back, and which identities the owner has
 * linked. An identity gets in only if he linked it while signed in with his passkey; nothing
 * here ever makes an account.
 */
import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { type Flow, openIdProvider } from '../../auth/oidc.ts';
import { giveBack, takeAttempt } from '../../auth/rate-limit.ts';
import { endSessions, findSession, SESSION_COOKIE, sessionLives } from '../../auth/sessions.ts';
import type { Deps } from '../../deps.ts';
import { seal, unseal } from '../../secrets.ts';
import { clientAddresses } from '../client-address.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';
import { signBrowserIn } from '../sign-in.ts';

/** What a browser carries to the provider and back: sealed, for one use, and short-lived. */
const FLOW_COOKIE = '__Host-oidc';
const FLOW_MS = 10 * 60_000;
const COOKIE = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const;
const CONTEXT = 'oidc-flow';
/** How far the provider's clock may run behind this one. */
const SKEW_MS = 60_000;
/** Linking takes a passkey used this lately. */
const FRESH = 10 * 60_000;

type Carried = Flow & {
  /** The sign-in that asked to link, or null for signing in. */
  link: string | null;
  at: number;
};

export function ssoRoutes(deps: Deps): Hono<Env> {
  const { db, config, clock, log } = deps;
  const provider = config.oidc && openIdProvider(config.oidc, config.appUrl);
  const routes = new Hono<Env>();
  const client = clientAddresses(deps);

  const leave = async (c: Context, link: string | null): Promise<string> => {
    if (!provider) throw new Error('not set up');
    // Phase one has one user; with more, the latest of them is asked for.
    const { after } = await db
      .selectFrom('users')
      .select((eb) => eb.fn.max('sso_after').as('after'))
      .executeTakeFirstOrThrow();
    const since = after && Math.max(0, Math.floor((clock().getTime() - after.getTime()) / 1000));
    // Linking takes whoever answers, so never someone left signed in on a shared computer.
    const { url, flow } = await provider.start(since ?? undefined, link !== null);
    const carried: Carried = { ...flow, link, at: clock().getTime() };
    const sealed = seal(config.appKey, CONTEXT, JSON.stringify(carried)).toString('base64url');
    setCookie(c, FLOW_COOKIE, sealed, { ...COOKIE, maxAge: FLOW_MS / 1000 });
    return url.href;
  };

  const carriedBack = (value: string | undefined): Carried | null => {
    const text = value && unseal(config.appKey, CONTEXT, Buffer.from(value, 'base64url'));
    const carried = text ? (JSON.parse(text) as Carried) : null;
    return carried && clock().getTime() - carried.at <= FLOW_MS ? carried : null;
  };

  const unreachable = (error: unknown) =>
    log.error(`the single sign-on provider could not be asked (${(error as Error).name})`);

  routes.get('/auth/oidc/start', async (c) => {
    if (!provider) return c.notFound();
    // Another site can send him here: a sign-in that stands is not swapped for a lesser one.
    const held = getCookie(c, SESSION_COOKIE);
    if (held && (await sessionLives(db, held, clock()))) return c.redirect('/');
    try {
      return c.redirect(await leave(c, null));
    } catch (error) {
      unreachable(error);
      return c.redirect('/?sso=failed');
    }
  });

  routes.get('/auth/oidc/callback', async (c) => {
    if (!provider) return c.notFound();
    const carried = carriedBack(getCookie(c, FLOW_COOKIE));
    deleteCookie(c, FLOW_COOKIE, COOKIE);
    if (!carried) return c.redirect('/?sso=failed');
    const back = carried.link ? '/settings/devices' : '/';
    // A stranger with a flow of their own must not be able to make this server ask the provider
    // as fast as they like.
    const attempt = await takeAttempt(db, `sso:${client(c)}`, clock());
    if (attempt === null) return c.redirect(`${back}?sso=failed`);
    let identity: Awaited<ReturnType<typeof provider.finish>>;
    try {
      identity = await provider.finish(new URL(c.req.url).search, carried);
    } catch (error) {
      log.info(`a single sign-on was not accepted (${(error as Error).name})`);
      return c.redirect(`${back}?sso=failed`);
    }
    // Said apart from "not linked": a linked account that lacks a claim is not unlinked.
    if (!identity) return c.redirect(carried.link ? `${back}?sso=refused` : '/?sso=lacks');

    if (carried.link) {
      // The sign-in that asked, still there: linking is never done for whoever holds the answer.
      const token = getCookie(c, SESSION_COOKIE);
      const found = token ? await findSession(db, token, clock()) : null;
      if (found?.session.hash !== carried.link || found.session.by !== 'passkey') {
        return c.redirect(`${back}?sso=failed`);
      }
      // Only an answer that gets someone something is given back.
      await giveBack(db, attempt);
      const { issuer, subject, label } = identity;
      await db
        .insertInto('oidc_identities')
        .values({
          user_id: found.user.id,
          issuer,
          subject,
          label,
          created_at: clock(),
          last_used_at: null,
        })
        .onConflict((conflict) => conflict.columns(['issuer', 'subject']).doUpdateSet({ label }))
        .execute();
      return c.redirect(`${back}?sso=linked`);
    }

    const linked = await db
      .selectFrom('oidc_identities as i')
      .innerJoin('users', 'users.id', 'i.user_id')
      .select(['i.id', 'i.user_id', 'users.sso_after'])
      .where('i.issuer', '=', identity.issuer)
      .where('i.subject', '=', identity.subject)
      .executeTakeFirst();
    if (!linked) return c.redirect('/?sso=refused');
    // The request to ask again travels through the browser: only the provider's answer counts.
    const { sso_after: after } = linked;
    if (after && !(identity.asked && identity.asked.getTime() >= after.getTime() - SKEW_MS)) {
      return c.redirect('/?sso=stale');
    }
    await giveBack(db, attempt);
    await db
      .updateTable('oidc_identities')
      .set({ last_used_at: clock() })
      .where('id', '=', linked.id)
      .execute();
    await signBrowserIn(c, deps, linked.user_id, { oidcIdentityId: linked.id });
    return c.redirect('/');
  });

  routes.get('/sso', async (c) => {
    const linked = await db
      .selectFrom('oidc_identities')
      .select(['id', 'label', 'last_used_at as lastUsedAt'])
      .where('user_id', '=', c.var.user.id)
      .orderBy('created_at')
      .execute();
    return c.json({ configured: !!provider, linked });
  });

  routes.post('/sso/link', async (c) => {
    if (!provider) return c.json({ error: 'single sign-on is not set up' }, 409);
    // He himself, there with his passkey now: not an old or a borrowed sign-in.
    const { by, createdAt, hash } = c.var.session;
    if (by !== 'passkey' || clock().getTime() - createdAt.getTime() > FRESH) {
      return c.json({ error: 'sign in with your passkey to link an account', fresh: true }, 403);
    }
    try {
      return c.json({ url: await leave(c, hash) });
    } catch (error) {
      unreachable(error);
      return c.json({ error: 'The sign-on provider cannot be reached.' }, 502);
    }
  });

  routes.delete('/sso/:id', async (c) => {
    if (c.var.session.by !== 'passkey') {
      return c.json({ error: 'sign in with your passkey to unlink', fresh: true }, 403);
    }
    const id = c.req.param('id');
    const mine = isId(id)
      ? await db
          .selectFrom('oidc_identities')
          .select('id')
          .where('id', '=', id)
          .where('user_id', '=', c.var.user.id)
          .executeTakeFirst()
      : undefined;
    if (!mine) return c.json({ error: 'not found' }, 404);
    await endSessions(db, c.var.user.id, clock(), { oidcIdentityId: mine.id });
    await db.deleteFrom('oidc_identities').where('id', '=', mine.id).execute();
    return c.body(null, 204);
  });

  return routes;
}
