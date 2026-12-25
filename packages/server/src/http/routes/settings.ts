import type { Settings } from '@jodmai/core/api';
import { Hono } from 'hono';
import { sql } from 'kysely';
import type { Deps } from '../../deps.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';

/** What a new account has until it chooses otherwise. */
const DEFAULTS: Settings = { layout: 'desk', theme: 'system' };

export function settingsRoutes({ db }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  routes.get('/settings', async (c) => {
    const row = await db
      .selectFrom('settings')
      .select('data')
      .where('owner_id', '=', c.var.user.id)
      .executeTakeFirst();
    return c.json({ ...DEFAULTS, ...(row?.data as Partial<Settings> | undefined) });
  });
  // The layout is all there is to choose so far.
  routes.patch('/settings', async (c) => {
    const { layout, ...rest } = await jsonBody(c);
    if ((layout !== 'desk' && layout !== 'talk') || Object.keys(rest).length > 0) {
      return c.json({ error: 'bad request' }, 400);
    }
    await db
      .insertInto('settings')
      .values({ owner_id: c.var.user.id, data: JSON.stringify({ layout }) })
      .onConflict((conflict) =>
        conflict.column('owner_id').doUpdateSet({ data: sql`settings.data || excluded.data` }),
      )
      .execute();
    return c.body(null, 204);
  });
  return routes;
}
