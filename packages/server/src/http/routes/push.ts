/**
 * This device's push subscription and what it is told. A subscription belongs to the sign-in
 * it was made in and ends with it.
 */
import type { PushSettings } from '@jodmai/core/api';
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { NotPublicError } from '../../net/public-address.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';

const MAX_ENDPOINT = 2_048;

/** A base64url value of exactly this many bytes, as the browser gives its keys. */
const bytes = (value: unknown, length: number): value is string =>
  typeof value === 'string' &&
  /^[\w-]+={0,2}$/.test(value) &&
  Buffer.from(value, 'base64url').length === length;

const settingsOf = (row: {
  preview: PushSettings['preview'];
  show_codes: boolean;
}): PushSettings => ({
  preview: row.preview,
  showCodes: row.show_codes,
});

/** The settings a body asks for, leaving out what it says nothing of. */
function asked({ preview, showCodes }: Record<string, unknown>) {
  if (preview !== undefined && preview !== 'full' && preview !== 'minimal') return null;
  if (showCodes !== undefined && typeof showCodes !== 'boolean') return null;
  // Checked above; the narrowing of `unknown` does not say so.
  return {
    ...(preview !== undefined && { preview: preview as PushSettings['preview'] }),
    ...(showCodes !== undefined && { show_codes: showCodes as boolean }),
  };
}

export function pushRoutes({ db, log, push }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  if (!push) return routes;
  const mine = (owner: string, endpoint: unknown) =>
    db
      .selectFrom('push_subscriptions')
      .selectAll()
      .where('owner_id', '=', owner)
      .where('endpoint', '=', String(endpoint));

  routes.get('/push', (c) => c.json({ publicKey: push.publicKey }));

  routes.post('/push/subscriptions', async (c) => {
    const body = await jsonBody(c);
    const { endpoint } = body;
    const { p256dh, auth } = (body.keys ?? {}) as Record<string, unknown>;
    const settings = asked(body);
    if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT || !settings) {
      return c.json({ error: 'not a subscription' }, 400);
    }
    if (!bytes(p256dh, 65) || !bytes(auth, 16)) return c.json({ error: 'not a subscription' }, 400);
    try {
      await push.resolve(new URL(endpoint), ['https:']);
    } catch (error) {
      if (!(error instanceof NotPublicError)) log.info('a push address could not be looked up');
      return c.json({ error: 'not an address a push can be sent to' }, 400);
    }
    const device = { owner_id: c.var.user.id, session_hash: c.var.session.hash, p256dh, auth };
    const row = await db
      .insertInto('push_subscriptions')
      .values({ ...device, endpoint, ...settings })
      .onConflict((conflict) => conflict.column('endpoint').doUpdateSet({ ...device, ...settings }))
      .returning(['preview', 'show_codes'])
      .executeTakeFirstOrThrow();
    return c.json(settingsOf(row));
  });

  routes.patch('/push/subscriptions', async (c) => {
    const body = await jsonBody(c);
    const settings = asked(body);
    if (!settings || Object.keys(settings).length === 0) {
      return c.json({ error: 'nothing to change' }, 400);
    }
    const row = await db
      .updateTable('push_subscriptions')
      .set(settings)
      .where('owner_id', '=', c.var.user.id)
      .where('endpoint', '=', String(body.endpoint))
      .returning(['preview', 'show_codes'])
      .executeTakeFirst();
    return row ? c.json(settingsOf(row)) : c.json({ error: 'not subscribed' }, 404);
  });

  routes.delete('/push/subscriptions', async (c) => {
    const { endpoint } = await jsonBody(c);
    await db
      .deleteFrom('push_subscriptions')
      .where('owner_id', '=', c.var.user.id)
      .where('endpoint', '=', String(endpoint))
      .execute();
    return c.body(null, 204);
  });

  routes.post('/push/test', async (c) => {
    const { endpoint } = await jsonBody(c);
    const device = await mine(c.var.user.id, endpoint).executeTakeFirst();
    if (!device) return c.json({ error: 'not subscribed' }, 404);
    const alert = { title: 'Jodmai', body: 'Notifications work on this device.', url: '/' };
    let status = 0;
    try {
      status = await push.send(device, JSON.stringify(alert));
    } catch {
      log.info('a test notification could not be sent');
    }
    return status >= 200 && status < 300
      ? c.body(null, 204)
      : c.json({ error: 'the push service did not take it' }, 502);
  });

  return routes;
}
