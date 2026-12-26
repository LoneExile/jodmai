/** Who is who, and what the owner has chosen about them. */
import type { Blocked, Chosen } from '@jodmai/core/api';
import { type Context, Hono } from 'hono';
import type { Db } from '../../db/client.ts';
import type { Deps } from '../../deps.ts';
import {
  acceptPerson,
  blockedPeople,
  blockPerson,
  mergePeople,
  splitAddress,
  unblockPerson,
} from '../../mail/people.ts';
import { suggestPeople } from '../../mail/suggest.ts';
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

  routes.get('/people/blocked', async (c) => c.json(await blockedPeople(db, c.var.user.id)));

  /** Those whose pictures he has said may always be shown. */
  routes.get('/people/pictures', async (c) => {
    const rows = await db
      .selectFrom('people as p')
      .innerJoin('person_addresses as a', 'a.person_id', 'p.id')
      .select(['p.id', 'p.name', 'a.address'])
      .where('p.owner_id', '=', c.var.user.id)
      .where('p.images_allowed', '=', true)
      .orderBy('p.name')
      .orderBy('a.address')
      .execute();
    const byPerson = Map.groupBy(rows, (row) => row.id);
    return c.json(
      [...byPerson.values()].map((mine) => ({
        id: mine[0]?.id as string,
        name: mine[0]?.name as string,
        addresses: mine.map((row) => row.address),
      })) satisfies Blocked[],
    );
  });

  routes.get('/people/suggest', async (c) =>
    c.json(await suggestPeople(db, c.var.user.id, c.req.query('q') ?? '')),
  );

  routes.patch('/people/:id', async (c) => {
    const id = c.req.param('id');
    const { notify, imagesAllowed } = await jsonBody(c);
    const notified = notify === 'always' || notify === 'never' || notify === null;
    const shown = typeof imagesAllowed === 'boolean';
    if ((notify !== undefined && !notified) || (imagesAllowed !== undefined && !shown)) {
      return c.json({ error: 'notify is always, never or null; imagesAllowed is yes or no' }, 400);
    }
    if (!notified && !shown) return c.json({ error: 'nothing to change' }, 400);
    const changed = isId(id)
      ? await db
          .updateTable('people')
          .set({ ...(notified && { notify }), ...(shown && { images_allowed: imagesAllowed }) })
          .where('owner_id', '=', c.var.user.id)
          .where('id', '=', id)
          .returning('id')
          .executeTakeFirst()
      : undefined;
    return changed ? c.body(null, 204) : missing(c);
  });

  routes.post('/people/:id/unblock', (c) =>
    does(c, (trx, ownerId, id) => unblockPerson(trx, ownerId, id)),
  );

  routes.post('/people/:id/accept', (c) =>
    does(c, (trx, ownerId, id) => acceptPerson(trx, ownerId, id)),
  );
  routes.post('/people/:id/block', (c) =>
    does(c, (trx, ownerId, id) => blockPerson(trx, ownerId, id)),
  );

  routes.post('/people/:id/merge', async (c) => {
    const { from } = await jsonBody(c);
    if (typeof from !== 'string' || !isId(from)) return c.json({ error: 'from is a person' }, 400);
    return does(c, (trx, ownerId, id) => mergePeople(trx, ownerId, id, from));
  });

  routes.post('/people/:id/split', async (c) => {
    const id = c.req.param('id');
    const { address } = await jsonBody(c);
    if (typeof address !== 'string' || address.length > 320) {
      return c.json({ error: 'an address is needed' }, 400);
    }
    const made = isId(id)
      ? await db.transaction().execute((trx) => splitAddress(trx, c.var.user.id, id, address))
      : null;
    return made ? c.json({ id: made }, 201) : missing(c);
  });

  return routes;

  /** One thing done to one person of the owner's. */
  async function does(
    c: Context<Env, '/people/:id'>,
    what: (trx: Db, ownerId: string, id: string) => Promise<boolean>,
  ) {
    const id = c.req.param('id');
    const done =
      isId(id) && (await db.transaction().execute((trx) => what(trx, c.var.user.id, id)));
    return done ? c.body(null, 204) : missing(c);
  }
}

const missing = (c: Context) => c.json({ error: 'no such person' }, 404);
