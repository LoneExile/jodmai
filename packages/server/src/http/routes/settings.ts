import { Hono } from 'hono';
import { sql } from 'kysely';
import type { Deps } from '../../deps.ts';
import { readSettings } from '../../mail/settings.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';

export function settingsRoutes({ db }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  routes.get('/settings', async (c) => c.json(await readSettings(db, c.var.user.id)));
  routes.patch('/settings', async (c) => {
    const { layout, signOnReplies, blockImages, ...rest } = await jsonBody(c);
    const change = {
      ...((layout === 'desk' || layout === 'talk') && { layout }),
      ...(typeof signOnReplies === 'boolean' && { signOnReplies }),
      ...(typeof blockImages === 'boolean' && { blockImages }),
    };
    // Every setting sent must be one there is, with a value it can take.
    const given = [layout, signOnReplies, blockImages];
    const sent = given.filter((value) => value !== undefined).length;
    if (sent === 0 || Object.keys(change).length !== sent || Object.keys(rest).length > 0) {
      return c.json({ error: 'bad request' }, 400);
    }
    await db
      .insertInto('settings')
      .values({ owner_id: c.var.user.id, data: JSON.stringify(change) })
      .onConflict((conflict) =>
        conflict.column('owner_id').doUpdateSet({ data: sql`settings.data || excluded.data` }),
      )
      .execute();
    return c.body(null, 204);
  });
  return routes;
}
