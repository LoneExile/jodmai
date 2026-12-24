import { FOLDERS, type Folder } from '@jodmai/core/api';
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import {
  type Cursor,
  listThreads,
  threadView,
  unreadCounts,
  writeCursor,
} from '../../mail/queries.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

const PAGE = 50;
const MOST = 100;

const folderNamed = (value: string): Folder | undefined =>
  FOLDERS.find((folder) => folder === value);

const TIME = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(?:\.\d{1,6})?[+-](\d\d)(?::[0-5]\d)?$/;

/** The database's own way of writing a time, and a time that can have been. */
function isTime(at: string): boolean {
  const found = TIME.exec(at);
  if (!found) return false;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0, offset = 0] = found
    .slice(1)
    .map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    year >= 1970 &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    offset <= 14
  );
}

/** Where a page starts, as a page before it said; null when it did not. */
function read(cursor: string): Cursor | null {
  const [at = '', id = ''] = Buffer.from(cursor, 'base64url').toString().split('|');
  return isTime(at) && isId(id) ? { at, id } : null;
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
    return c.json({ ...page, next: page.next && writeCursor(page.next) });
  });

  routes.get('/threads/:id', async (c) => {
    const id = c.req.param('id');
    const folder = folderNamed(c.req.query('folder') ?? 'inbox') ?? 'inbox';
    const given = c.req.query('before');
    const before = given === undefined ? null : read(given);
    if (given !== undefined && !before) return c.json({ error: 'bad request' }, 400);
    const view = isId(id) ? await threadView(db, c.get('user').id, id, folder, before) : null;
    return view ? c.json(view) : c.json({ error: 'not found' }, 404);
  });

  routes.get('/folders', async (c) => c.json(await unreadCounts(db, c.get('user').id)));
  return routes;
}
