import { type MessageView, PICTURE_TYPES } from '@jodmai/core/api';
import { type Context, Hono } from 'hono';
import { sql } from 'kysely';
import type { Deps } from '../../deps.ts';
import { storedMessage, tooManyPictures } from '../../mail/queries.ts';
import { oneClickPost, unsubscribe } from '../../mail/unsubscribe.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

/** Nothing a message brings may run or be taken for a page of ours. */
const DOWNLOAD_POLICY = "default-src 'none'; sandbox";
/** Types a browser only ever draws; everything else is just bytes. */

const encoded = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

export function download(
  c: Context,
  type: string,
  disposition: string,
  body: Uint8Array | ReadableStream<Uint8Array>,
) {
  c.header('Content-Type', type);
  c.header('Content-Disposition', disposition);
  c.header('Content-Security-Policy', DOWNLOAD_POLICY);
  // A view of a larger buffer would send its neighbours with it.
  return c.body(body instanceof Uint8Array ? new Uint8Array(body) : (body as ReadableStream));
}

const missing = (c: Context) => c.json({ error: 'not found' }, 404);

export function messageRoutes(deps: Deps): Hono<Env> {
  const { db, blobs, reader, log, oneClick = oneClickPost() } = deps;
  const routes = new Hono<Env>();

  /** The HTML with its links taken out; none of it when that cannot be done. */
  async function defused(html: string): Promise<Pick<MessageView, 'html' | 'linksOff'>> {
    try {
      const { html: without, links, more } = await reader.defuse(html);
      return { html: without, linksOff: { links, more } };
    } catch (error) {
      log.error(`a message could not be made safe to show: ${(error as Error).name}`);
      return { html: null, linksOff: null };
    }
  }

  const found = (c: Context<Env>) => {
    const id = c.req.param('id') ?? '';
    return isId(id) ? storedMessage(db, c.get('user').id, id) : null;
  };

  routes.get('/messages/:id', async (c) => {
    const message = await found(c);
    if (!message) return missing(c);
    const { view, html, tooComplex } = message;
    const body =
      view.marks.suspicious && html !== null ? await defused(html) : { html, linksOff: null };
    // What could not be made safe to show is read as words, and the page says why.
    const unshown = html !== null && body.html === null;
    return c.json({ ...view, ...body, tooComplex: tooComplex || unshown } satisfies MessageView);
  });

  routes.post('/messages/:id/unsubscribe', async (c) => {
    const id = c.req.param('id');
    if (!isId(id)) return missing(c);
    const leaving = { db, blobs, log, post: oneClick };
    const done = await unsubscribe(leaving, c.get('user').id, id);
    if (done === 'gone') return missing(c);
    if (done === 'refused') return c.json({ error: 'this list cannot be left from here' }, 422);
    if (done === 'failed') return c.json({ error: 'the list did not take it' }, 502);
    return c.json(done);
  });

  routes.get('/messages/:id/raw', async (c) => {
    const message = await found(c);
    if (!message) return missing(c);
    const bytes = await blobs.get(message.blob);
    return download(c, 'message/rfc822', 'attachment; filename="message.eml"', bytes);
  });

  routes.get('/attachments/:id', async (c) => {
    const id = c.req.param('id');
    if (!isId(id)) return missing(c);
    const { rows } = await sql<{
      part_id: string;
      filename: string;
      blob: string;
      picture: boolean;
      pictures: number;
      bytes: number;
    }>`
      select a.part_id, a.filename, m.blob, a.placed as picture,
          p.pictures, p.bytes
        from attachments a join messages m on m.id = a.message_id
        cross join lateral (
          select count(*)::int as pictures, coalesce(sum(size), 0)::float8 as bytes
            from attachments o
            where o.message_id = a.message_id and o.placed
        ) p
        where a.id = ${id} and a.owner_id = ${c.get('user').id}
    `.execute(db);
    const stored = rows[0];
    if (!stored) return missing(c);
    if (stored.picture && tooManyPictures(stored.pictures, stored.bytes)) {
      return c.json({ error: 'too large to show here' }, 413);
    }
    const part = await reader.part(stored.blob, () => blobs.get(stored.blob), stored.part_id);
    if (!part) return missing(c);
    const ascii = stored.filename.replace(/[^ -~]|["\\]/g, '_');
    return download(
      c,
      PICTURE_TYPES.test(part.contentType) ? part.contentType : 'application/octet-stream',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encoded(stored.filename)}`,
      part.bytes,
    );
  });
  return routes;
}
