import { FOLDERS, type Folder } from '@jodmai/core/api';
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { type Cursor, listThreads, threadView, unreadCounts } from '../../mail/queries.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

const PAGE = 50;
const MOST = 100;

const folderNamed = (value: string): Folder | undefined =>
  FOLDERS.find((folder) => folder === value);

/** A cursor is opaque to the page: where the page before it ended. */
const written = ({ at, id }: Cursor) => Buffer.from(`${at}|${id}`).toString('base64url');

function read(cursor: string): Cursor | null {
  const [at = '', id = ''] = Buffer.from(cursor, 'base64url').toString().split('|');
  // The database's own way of writing a time; nothing else is passed on to it.
  const time = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d)?$/.test(at);
  return time && isId(id) ? { at, id } : null;
}

export function threadRoutes({ db }: Deps): Hono<Env> {
  const routes = new Hono<Env>();

  routes.get('/threads', async (c) => {
    const folder = folderNamed(c.req.query('folder') ?? 'inbox');
    const limit = Number(c.req.query('limit') ?? PAGE);
    const given = c.req.query('cursor');
    const cursor = given === undefined ? null : read(given);
    if (!folder || (given !== undefined && !cursor)) return c.json({ error: 'bad request' }, 400);
    if (!Number.isInteger(limit) || limit < 1 || limit > MOST) {
      return c.json({ error: 'bad request' }, 400);
    }
    const page = await listThreads(db, c.get('user').id, folder, { cursor, limit });
    return c.json({ ...page, next: page.next && written(page.next) });
  });

  routes.get('/threads/:id', async (c) => {
    const id = c.req.param('id');
    const folder = folderNamed(c.req.query('folder') ?? 'inbox') ?? 'inbox';
    const view = isId(id) ? await threadView(db, c.get('user').id, id, folder) : null;
    return view ? c.json(view) : c.json({ error: 'not found' }, 404);
  });

  routes.get('/folders', async (c) => c.json(await unreadCounts(db, c.get('user').id)));
  return routes;
}
