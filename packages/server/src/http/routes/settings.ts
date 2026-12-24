import type { Settings } from '@jodmai/core/api';
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import type { Env } from '../env.ts';

/** What a new account has until it chooses otherwise. */
const DEFAULTS: Settings = { layout: 'desk', theme: 'system' };

export function settingsRoutes({ db }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  routes.get('/settings', async (c) => {
    const row = await db
      .selectFrom('settings')
      .select('data')
      .where('owner_id', '=', c.get('user').id)
      .executeTakeFirst();
    return c.json({ ...DEFAULTS, ...(row?.data as Partial<Settings> | undefined) });
  });
  return routes;
}
