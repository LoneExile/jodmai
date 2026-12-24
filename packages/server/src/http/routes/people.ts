/** What the owner has chosen about a sender: whether their mail rings. */
import type { Chosen } from '@jodmai/core/api';
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

export function peopleRoutes({ db }: Deps): Hono<Env> {
  const routes = new Hono<Env>();

  routes.get('/people', async (c) => {
    const rows = await db
      .selectFrom('people as p')
      .innerJoin('person_addresses as a', 'a.person_id', 'p.id')
      .select(['p.id', 'p.name', 'p.notify', 'a.address'])
      .distinctOn('p.id')
      .where('p.owner_id', '=', c.var.user.id)
      .where('p.notify', 'is not', null)
      .orderBy('p.id')
      .orderBy('a.address')
      .execute();
    const chosen = rows
      .map((row) => ({ ...row, notify: row.notify as Chosen['notify'] }))
      .sort((a, b) => (a.name || a.address).localeCompare(b.name || b.address));
    return c.json(chosen satisfies Chosen[]);
  });

  routes.patch('/people/:id', async (c) => {
    const id = c.req.param('id');
    const { notify } = await jsonBody(c);
    if (notify !== null && notify !== 'always' && notify !== 'never') {
      return c.json({ error: 'notify is always, never or null' }, 400);
    }
    const changed = isId(id)
      ? await db
          .updateTable('people')
          .set({ notify })
          .where('owner_id', '=', c.var.user.id)
          .where('id', '=', id)
          .returning('id')
          .executeTakeFirst()
      : undefined;
    return changed ? c.body(null, 204) : c.json({ error: 'no such person' }, 404);
  });

  return routes;
}
