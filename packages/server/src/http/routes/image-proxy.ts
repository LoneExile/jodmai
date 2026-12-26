/**
 * Pictures from elsewhere, when the owner asks to see them: the server says which of a mail's
 * it will fetch, and serves only those.
 */
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { isSigned, pictureLink } from '../../mail/picture-links.ts';
import { judgeMessage } from '../../mail/queries.ts';
import { fetchPicture, NotPublicError, PictureError } from '../../net/picture.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

/** How many pictures are fetched at once, and how many may wait their turn. */
const AT_ONCE = 8;
const MOST_WAITING = 200;

function inTurn(most: number) {
  let free = most;
  const waiting: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T | null> => {
    if (free > 0) free--;
    else if (waiting.length >= MOST_WAITING) return null;
    else await new Promise<void>((turn) => waiting.push(turn));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

export function imageRoutes({ db, config, reader, clock, log, pictures }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  const turn = inTurn(AT_ONCE);

  /** Each address of the mail's pictures, to where the server serves it. */
  routes.get('/messages/:id/images', async (c) => {
    const id = c.req.param('id');
    const ownerId = c.get('user').id;
    const message = isId(id)
      ? await db
          .selectFrom('messages')
          .select(['html', 'too_complex', 'unreadable'])
          .where('owner_id', '=', ownerId)
          .where('id', '=', id)
          .executeTakeFirst()
      : undefined;
    if (!message) return c.json({ error: 'not found' }, 404);
    // Nothing of a trick is fetched: the fetch itself would tell its sender it was opened.
    const trick = (await judgeMessage(db, ownerId, id))?.marks.suspicious !== false;
    const shown = !trick && !message.too_complex && !message.unreadable ? message.html : null;
    const sources = shown === null ? [] : await reader.pictures(shown).catch(() => []);
    const now = clock();
    return c.json(
      Object.fromEntries(
        sources.map((source) => [source, pictureLink(config.appKey, ownerId, source, now)]),
      ),
    );
  });

  routes.get('/image', async (c) => {
    const given = {
      u: c.req.query('u') ?? '',
      e: c.req.query('e') ?? '',
      s: c.req.query('s') ?? '',
    };
    if (!isSigned(config.appKey, c.get('user').id, given, clock())) {
      return c.json({ error: 'not a picture of yours' }, 403);
    }
    try {
      const picture = await turn(() => fetchPicture(given.u, pictures));
      if (!picture) return c.json({ error: 'too many pictures at once' }, 429);
      c.header('Content-Type', picture.type);
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Cache-Control', 'private, max-age=86400');
      return c.body(new Uint8Array(picture.bytes));
    } catch (error) {
      if (error instanceof NotPublicError) return c.json({ error: 'not a public address' }, 403);
      if (!(error instanceof PictureError)) {
        // Never the address: it may name the reader.
        log.info(`a picture could not be fetched: ${(error as Error).name}`);
      }
      return c.json({ error: 'the picture could not be had' }, 502);
    }
  });

  return routes;
}
