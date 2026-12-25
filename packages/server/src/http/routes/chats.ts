/** Talk's conversations: the lists of its tabs, one of them, its files, and where it goes. */
import type { NotifyChoice } from '@jodmai/core/api';
import type { Lane } from '@jodmai/core/chat';
import { type Context, Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import {
  chatFiles,
  chatParts,
  chatView,
  listChats,
  placeInDesk,
} from '../../mail/conversations.ts';
import { chooseForChat } from '../../mail/people.ts';
import { zipped } from '../../mail/zip.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';
import { isId, readCursor } from '../params.ts';
import { download } from './messages.ts';

const PAGE = 50;
const MOST = 100;
const LANES: Lane[] = ['people', 'updates', 'new'];

const missing = (c: Context) => c.json({ error: 'not found' }, 404);
const bad = (c: Context) => c.json({ error: 'bad request' }, 400);

export function chatRoutes({ db, blobs, reader, log }: Deps): Hono<Env> {
  const routes = new Hono<Env>();

  routes.get('/chats', async (c) => {
    const lane = LANES.find((known) => known === (c.req.query('lane') ?? 'people'));
    const limit = Number(c.req.query('limit') ?? PAGE);
    const given = c.req.query('cursor');
    const cursor = given === undefined ? null : readCursor(given);
    if (!lane || (given !== undefined && !cursor)) return bad(c);
    if (!Number.isInteger(limit) || limit < 1 || limit > MOST) return bad(c);
    return c.json(await listChats(db, c.var.user.id, lane, { cursor, limit }));
  });

  routes.get('/chats/:id/thread', async (c) => {
    const id = c.req.param('id');
    const place = isId(id) ? await placeInDesk(db, c.var.user.id, id) : null;
    return place ? c.json(place) : missing(c);
  });

  routes.get('/chats/:id/messages', async (c) => {
    const id = c.req.param('id');
    const given = c.req.query('before');
    const before = given === undefined ? null : readCursor(given);
    if (given !== undefined && !before) return bad(c);
    const view = isId(id) ? await chatView(db, c.var.user.id, id, before) : null;
    return view ? c.json(view) : missing(c);
  });

  routes.get('/chats/:id/files', async (c) => {
    const id = c.req.param('id');
    const files = isId(id) ? await chatFiles(db, c.var.user.id, id) : null;
    return files ? c.json(files) : missing(c);
  });

  routes.get('/chats/:id/files.zip', async (c) => {
    const id = c.req.param('id');
    const parts = isId(id) ? await chatParts(db, c.var.user.id, id) : null;
    if (!parts) return missing(c);
    const body = zipped(parts, async ({ blob, partId }) => {
      const part = await reader.part(blob, () => blobs.get(blob), partId);
      if (!part) log.error('a file could not be read and is not in the archive');
      return part?.bytes;
    });
    return download(c, 'application/zip', 'attachment; filename="files.zip"', body);
  });

  routes.patch('/chats/:id', async (c) => {
    const id = c.req.param('id');
    const { lane, notify } = await jsonBody(c);
    const to: 'people' | 'updates' | undefined =
      lane === 'people' || lane === 'updates' ? lane : undefined;
    const rings: NotifyChoice | null | undefined =
      notify === 'always' || notify === 'never' || notify === null ? notify : undefined;
    if (to !== lane || rings !== notify || (to === undefined && rings === undefined)) {
      return bad(c);
    }
    const choice = { ...(to && { lane: to }), ...(rings !== undefined && { notify: rings }) };
    const done =
      isId(id) &&
      (await db.transaction().execute((trx) => chooseForChat(trx, c.var.user.id, id, choice)));
    return done ? c.body(null, 204) : missing(c);
  });

  return routes;
}
