import { FOLDERS, type Folder } from '@jodmai/core/api';
import { parseQuery } from '@jodmai/core/search';
import { Hono } from 'hono';
import { sql } from 'kysely';
import type { Deps } from '../../deps.ts';
import { placeInTalk } from '../../mail/conversations.ts';
import { listThreads, threadView, unreadCounts, writeCursor } from '../../mail/queries.ts';
import { search } from '../../mail/search.ts';
import { inTurn } from '../../turns.ts';
import type { Env } from '../env.ts';
import { isId, readCursor } from '../params.ts';

const PAGE = 50;
const MOST = 100;

/** A search holds a database connection that taking in mail needs too: few at once, none long. */
const SEARCHES_AT_ONCE = 2;
const SEARCHES_WAITING = 8;
const LONGEST_SEARCH_MS = 8000;
/** `from:`, `to:`, `subject:` and `label:` together: each is a look through every mail. */
const MOST_FIELD_FILTERS = 5;
const LONGEST_QUERY = 1000;

/** A named zone of the tz database, which days of a search are counted in; else UTC. */
function timeZone(value: string | undefined): string {
  if (!value || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(value)) return 'UTC';
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

const folderNamed = (value: string): Folder | undefined =>
  FOLDERS.find((folder) => folder === value);

export function threadRoutes({ db }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  const turn = inTurn(SEARCHES_AT_ONCE, SEARCHES_WAITING);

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

  routes.get('/search', async (c) => {
    const limit = Number(c.req.query('limit') ?? PAGE);
    const given = c.req.query('cursor');
    const cursor = given === undefined ? null : readCursor(given);
    const q = c.req.query('q') ?? '';
    if ((given !== undefined && !cursor) || q.length > LONGEST_QUERY) {
      return c.json({ error: 'bad request' }, 400);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MOST) {
      return c.json({ error: 'bad request' }, 400);
    }
    const asked = { cursor, limit, timeZone: timeZone(c.req.query('tz')) };
    const query = parseQuery(q);
    const { from, to, subject, label } = query;
    if (from.length + to.length + subject.length + label.length > MOST_FIELD_FILTERS) {
      const error = `Use at most ${MOST_FIELD_FILTERS} of from:, to:, subject: and label: at once.`;
      return c.json({ error }, 422);
    }
    const done = await turn(c.req.raw.signal);
    if (!done) return c.json({ error: 'Too many searches at once. Try again.' }, 503);
    try {
      // Gone while it waited: he typed on, or closed the page.
      if (c.req.raw.signal.aborted) return c.body(null, 204);
      const found = await db.transaction().execute(async (trx) => {
        const longest = String(LONGEST_SEARCH_MS);
        await sql`select set_config('statement_timeout', ${longest}, true)`.execute(trx);
        return search(trx, c.get('user').id, query, asked);
      });
      return c.json(found);
    } catch (error) {
      // PostgreSQL's code for a statement it gave up on.
      if ((error as { code?: string }).code !== '57014') throw error;
      return c.json({ error: 'That search takes too long. Add a word or a date.' }, 503);
    } finally {
      done();
    }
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
