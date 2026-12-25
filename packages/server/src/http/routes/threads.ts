import { FOLDERS, type Folder } from '@jodmai/core/api';
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { placeInTalk } from '../../mail/conversations.ts';
import { listThreads, threadView, unreadCounts, writeCursor } from '../../mail/queries.ts';
import type { Env } from '../env.ts';
import { isId, readCursor } from '../params.ts';

const PAGE = 50;
const MOST = 100;

const folderNamed = (value: string): Folder | undefined =>
  FOLDERS.find((folder) => folder === value);

export function threadRoutes({ db }: Deps): Hono<Env> {
  const routes = new Hono<Env>();

  routes.get('/threads', async (c) => {
    const folder = folderNamed(c.req.query('folder') ?? 'inbox');
    const limit = Number(c.req.query('limit') ?? PAGE);
    const given = c.req.query('cursor');
    const cursor = given === undefined ? null : readCursor(given);
    if (!folder || (given !== undefined && !cursor)) return c.json({ error: 'bad request' }, 400);
    if (!Number.isInteger(limit) || limit < 1 || limit > MOST) {
      return c.json({ error: 'bad request' }, 400);
    }
    const page = await listThreads(db, c.get('user').id, folder, { cursor, limit });
    return c.json({ ...page, next: page.next && writeCursor(page.next) });
  });

  routes.get('/threads/:id', async (c) => {
    const id = c.req.param('id');
    const folder = folderNamed(c.req.query('folder') ?? 'inbox') ?? 'inbox';
    const given = c.req.query('before');
    const before = given === undefined ? null : readCursor(given);
    if (given !== undefined && !before) return c.json({ error: 'bad request' }, 400);
    const view = isId(id) ? await threadView(db, c.get('user').id, id, folder, before) : null;
    return view ? c.json(view) : c.json({ error: 'not found' }, 404);
  });

  routes.get('/threads/:id/chat', async (c) => {
    const id = c.req.param('id');
    const place = isId(id) ? await placeInTalk(db, c.get('user').id, id) : null;
    return place ? c.json(place) : c.json({ error: 'not found' }, 404);
  });

  routes.get('/folders', async (c) => c.json(await unreadCounts(db, c.get('user').id)));
  return routes;
}
