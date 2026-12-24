import type { MessageView } from '@jodmai/core/api';
import { tooComplexToShow } from '@jodmai/core/html-text';
import { type Context, Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { storedMessage } from '../../mail/queries.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

/** Nothing a message brings may run or be taken for a page of ours. */
const DOWNLOAD_POLICY = "default-src 'none'; sandbox";
/** Types a browser only ever draws; everything else is just bytes. */
const PICTURE = /^image\/(png|jpeg|gif|webp|avif)$/;

const encoded = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

function download(c: Context, type: string, disposition: string, bytes: Uint8Array) {
  c.header('Content-Type', type);
  c.header('Content-Disposition', disposition);
  c.header('Content-Security-Policy', DOWNLOAD_POLICY);
  // A view of a larger buffer would send its neighbours with it.
  return c.body(new Uint8Array(bytes));
}

const missing = (c: Context) => c.json({ error: 'not found' }, 404);

export function messageRoutes({ db, blobs, reader, log }: Deps): Hono<Env> {
  const routes = new Hono<Env>();

  /** The HTML of a message, or that it is more than can be shown. */
  async function html(blob: string): Promise<Pick<MessageView, 'html' | 'tooComplex'>> {
    try {
      const mail = await reader.parse(await blobs.get(blob));
      if (mail.html === null || !tooComplexToShow(mail.html)) {
        return { html: mail.html, tooComplex: false };
      }
    } catch (error) {
      log.error(`a stored message could not be read: ${(error as Error).name}`);
    }
    return { html: null, tooComplex: true };
  }

  const found = (c: Context<Env>) => {
    const id = c.req.param('id') ?? '';
    return isId(id) ? storedMessage(db, c.get('user').id, id) : null;
  };

  routes.get('/messages/:id', async (c) => {
    const message = await found(c);
    if (!message) return missing(c);
    const body = message.hasHtml ? await html(message.blob) : { html: null, tooComplex: false };
    return c.json({ ...message.view, ...body } satisfies MessageView);
  });

  routes.get('/messages/:id/raw', async (c) => {
    const message = await found(c);
    if (!message) return missing(c);
    const bytes = await blobs.get(message.blob);
    return download(c, 'message/rfc822', 'attachment; filename="message.eml"', bytes);
  });

  routes.get('/attachments/:id', async (c) => {
    const id = c.req.param('id');
    const stored = isId(id)
      ? await db
          .selectFrom('attachments as a')
          .innerJoin('messages as m', 'm.id', 'a.message_id')
          .select(['a.part_id', 'a.filename', 'm.blob'])
          .where('a.id', '=', id)
          .where('a.owner_id', '=', c.get('user').id)
          .executeTakeFirst()
      : undefined;
    const part = stored && (await reader.part(await blobs.get(stored.blob), stored.part_id));
    if (!stored || !part) return missing(c);
    const ascii = stored.filename.replace(/[^ -~]|["\\]/g, '_');
    return download(
      c,
      PICTURE.test(part.contentType) ? part.contentType : 'application/octet-stream',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encoded(stored.filename)}`,
      part.bytes,
    );
  });
  return routes;
}
