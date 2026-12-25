/** Drafts, their files, and Send. */
import type { Replaced } from '@jodmai/core/api';
import type { Addr } from '@jodmai/core/types';
import { type Context, Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { knownMarks } from '../../mail/queries.ts';
import {
  addFile,
  createDraft,
  DraftError,
  deleteDraft,
  listDrafts,
  readDraft,
  removeFile,
  updateDraft,
  type Written,
} from '../../outbox/drafts.ts';
import { enqueueSend, SendError } from '../../outbox/enqueue.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

/** What the parts of a mail may weigh so that, encoded, the mail still goes. */
const ENCODED = 1.37;
const MOST_BYTES = 25 * 1024 * 1024;
const MOST_ADDRESSES = 100;
const MOST_ADDRESS = 320;
const MOST_NAME = 200;
const MOST_SUBJECT = 2000;
const MOST_TEXT = 1_000_000;

const short = (value: unknown, most: number): value is string =>
  typeof value === 'string' && value.length <= most;

function addresses(value: unknown): Addr[] | null {
  if (!Array.isArray(value) || value.length > MOST_ADDRESSES) return null;
  const read: Addr[] = [];
  for (const one of value as { address?: unknown; name?: unknown }[]) {
    if (!one || !short(one.address, MOST_ADDRESS) || !one.address) return null;
    if (one.name !== undefined && !short(one.name, MOST_NAME)) return null;
    read.push({ address: one.address, ...(one.name && { name: one.name }) });
  }
  return read;
}

/** The fields of a body that are a draft's, or null when one of them is not as it must be. */
function written(body: Record<string, unknown>): Written | null {
  const read: Written = {};
  for (const key of ['to', 'cc', 'bcc'] as const) {
    if (body[key] === undefined) continue;
    const list = addresses(body[key]);
    if (!list) return null;
    read[key] = list;
  }
  const { from, subject, text, html } = body;
  if (from !== undefined && !short(from, MOST_ADDRESS)) return null;
  if (subject !== undefined && !short(subject, MOST_SUBJECT)) return null;
  if (text !== undefined && !short(text, MOST_TEXT)) return null;
  if (html !== undefined && html !== null && !short(html, MOST_TEXT)) return null;
  return {
    ...read,
    ...(from !== undefined && { from: from as string }),
    ...(subject !== undefined && { subject: subject as string }),
    ...(text !== undefined && { text: text as string }),
    ...(html !== undefined && { html: html as string | null }),
  };
}

/** The draft a body says it takes the place of; null when what it says is not that. */
export function replaced(value: unknown): Replaced | null | undefined {
  if (value === undefined) return undefined;
  const { id, version } = (value ?? {}) as Record<string, unknown>;
  return typeof id === 'string' && isId(id) && Number.isSafeInteger(version)
    ? { id, version: version as number }
    : null;
}

/** `If-Match: "3"`, the version the change was made on. */
export function version(c: Context): number | null {
  const found = /^(?:W\/)?"?(\d{1,9})"?$/.exec(c.req.header('if-match') ?? '');
  return found ? Number(found[1]) : null;
}

const STATUS = {
  gone: 404,
  stale: 409,
  sent_elsewhere: 409,
  locked: 409,
  unconfirmed: 409,
  too_large: 413,
  too_complex: 413,
  no_sender: 422,
  no_recipients: 422,
  too_many_recipients: 422,
  from_not_allowed: 422,
  bad_address: 422,
} as const;

/** What a refusal of a draft or a send answers; anything else is the server's fault. */
export function refused(c: Context, error: unknown, more: object = {}) {
  if (error instanceof DraftError || error instanceof SendError) {
    return c.json({ error: error.code, ...more }, STATUS[error.code]);
  }
  throw error;
}

export function draftRoutes({ db, blobs, reader, clock, send }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  const most = Math.floor((send?.limits.bytes ?? MOST_BYTES) / ENCODED);

  routes.get('/drafts', async (c) => c.json(await listDrafts(db, c.var.user.id)));

  routes.post('/drafts', async (c) => {
    const body = await jsonBody(c);
    const fields = written(body);
    const replaces = replaced(body.replaces);
    if (!fields || replaces === null) return c.json({ error: 'not a draft' }, 400);
    try {
      const id = await createDraft(db, c.var.user.id, fields, {
        apart: body.apart === true,
        ...(replaces && { replaces }),
        now: clock(),
      });
      return c.json(await readDraft(db, c.var.user.id, id), 201);
    } catch (error) {
      return refused(c, error);
    }
  });

  routes.get('/drafts/:id', async (c) => {
    const id = c.req.param('id');
    const draft = isId(id) ? await readDraft(db, c.var.user.id, id) : null;
    return draft ? c.json(draft) : c.json({ error: 'gone' }, 404);
  });

  routes.put('/drafts/:id', async (c) => {
    const id = c.req.param('id');
    const at = version(c);
    const fields = written(await jsonBody(c));
    if (!isId(id)) return c.json({ error: 'gone' }, 404);
    if (!fields || at === null) return c.json({ error: 'a draft and its version are needed' }, 400);
    try {
      await updateDraft(db, c.var.user.id, id, at, fields, clock());
      return c.json(await readDraft(db, c.var.user.id, id));
    } catch (error) {
      // With what stands there now, so that the page can show what changed.
      return refused(c, error, { draft: await readDraft(db, c.var.user.id, id) });
    }
  });

  routes.delete('/drafts/:id', async (c) => {
    const id = c.req.param('id');
    const at = version(c);
    if (!isId(id)) return c.json({ error: 'gone' }, 404);
    // Only what the page has seen is deleted: another device may have written since.
    if (at === null) return c.json({ error: 'the version is needed' }, 400);
    try {
      await deleteDraft(db, c.var.user.id, id, at, clock());
      return c.body(null, 204);
    } catch (error) {
      return refused(c, error);
    }
  });

  routes.post('/drafts/:id/files', async (c) => {
    const id = c.req.param('id');
    let filename: string;
    try {
      filename = decodeURIComponent(c.req.header('x-file-name') ?? '').slice(0, MOST_NAME);
    } catch {
      filename = '';
    }
    if (!isId(id)) return c.json({ error: 'gone' }, 404);
    if (!filename) return c.json({ error: 'the file needs a name' }, 400);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const contentType = (c.req.header('content-type') ?? '').slice(0, MOST_NAME);
    try {
      const file = { filename, contentType, bytes };
      const added = await addFile({ db, blobs }, c.var.user.id, id, file, most, clock());
      return c.json(added, 201);
    } catch (error) {
      return refused(c, error, { limit: most });
    }
  });

  routes.delete('/drafts/:id/files/:fileId', async (c) => {
    const { id, fileId } = c.req.param();
    if (!isId(id) || !isId(fileId)) return c.json({ error: 'gone' }, 404);
    try {
      return c.json({ version: await removeFile(db, c.var.user.id, id, fileId, clock()) });
    } catch (error) {
      return refused(c, error);
    }
  });

  routes.post('/drafts/:id/send', async (c) => {
    const id = c.req.param('id');
    const at = version(c);
    if (!send) return c.json({ error: 'sending is not set up on this server' }, 503);
    if (!isId(id)) return c.json({ error: 'gone' }, 404);
    if (at === null) return c.json({ error: 'the version is needed' }, 400);
    try {
      const deps = { db, blobs, reader, clock, limits: send.limits };
      const queued = await enqueueSend(deps, c.var.user.id, id, at);
      const { outboxId, sendAfter } = queued;
      // Counted here, so that a wrong clock on his device cannot take the time to undo.
      const seconds = Math.max(0, Math.ceil((sendAfter.getTime() - clock().getTime()) / 1000));
      const to = await db
        .selectFrom('outbox_recipients')
        .select('address')
        .where('outbox_id', '=', outboxId)
        .execute();
      const marked = await knownMarks(db, c.var.user.id);
      const known = marked(to).flatMap((one) => (one.known ? [one.address.toLowerCase()] : []));
      return c.json({ outboxId, sendAfter: sendAfter.toISOString(), seconds, known });
    } catch (error) {
      return refused(c, error, { limit: send.limits.bytes });
    }
  });

  return routes;
}
