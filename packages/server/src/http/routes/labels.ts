/** The owner's own labels. The inbox, junk and the bin are labels too, but not his to edit. */
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { change, lockOwner } from '../../ingest/derived.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

const MAX_NAME = 100;

export function labelRoutes({ db }: Deps): Hono<Env> {
  const routes = new Hono<Env>();

  routes.get('/labels', async (c) => {
    const labels = await db
      .selectFrom('labels')
      .select(['id', 'name', 'color'])
      .where('owner_id', '=', c.var.user.id)
      .where('system', 'is', null)
      .orderBy('name')
      .execute();
    return c.json(labels);
  });

  routes.post('/labels', async (c) => {
    const body = await jsonBody(c);
    const name = typeof body.name === 'string' ? body.name.trim().toWellFormed() : '';
    if (!name || name.length > MAX_NAME || /\p{Cc}/u.test(name)) {
      return c.json({ error: 'a label is a name of one line' }, 400);
    }
    const made = await db
      .insertInto('labels')
      .values({ owner_id: c.var.user.id, name, color: null, system: null })
      .onConflict((conflict) => conflict.doNothing())
      .returning(['id', 'name', 'color'])
      .executeTakeFirst();
    return made ? c.json(made, 201) : c.json({ error: 'there is such a label already' }, 409);
  });

  routes.delete('/labels/:id', async (c) => {
    const id = c.req.param('id');
    const owner = c.var.user.id;
    if (!isId(id)) return c.json({ error: 'not found' }, 404);
    const removed = await db.transaction().execute(async (trx) => {
      await lockOwner(trx, owner);
      const carried = await trx
        .selectFrom('message_labels')
        .select('message_id')
        .where('label_id', '=', id)
        .where('owner_id', '=', owner)
        .execute();
      const gone = await trx
        .deleteFrom('labels')
        .where('id', '=', id)
        .where('owner_id', '=', owner)
        .where('system', 'is', null)
        .returning('id')
        .executeTakeFirst();
      if (!gone) return false;
      for (const { message_id } of carried) await change(trx, owner, message_id);
      return true;
    });
    return removed ? c.body(null, 204) : c.json({ error: 'not found' }, 404);
  });

  return routes;
}
