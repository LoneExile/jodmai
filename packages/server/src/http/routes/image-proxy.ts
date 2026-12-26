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

/** How many pictures are fetched at once, and how many may wait: as many as one mail shows. */
const AT_ONCE = 8;
const MOST_WAITING = 500;

function inTurn(most: number) {
  let free = most;
  const waiting: (() => void)[] = [];
  /** A turn, given back by calling it; null when too many already wait. */
  return async (): Promise<(() => void) | null> => {
    if (free > 0) free--;
    else if (waiting.length >= MOST_WAITING) return null;
    else await new Promise<void>((turn) => waiting.push(turn));
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const next = waiting.shift();
      if (next) next();
      else free++;
    };
  };
}

const SLICE = 64 * 1024;
const LONGEST_HELD_MS = 60_000;

/** The bytes a slice at a time, as the reader takes them; the turn lasts until they are gone. */
function handed(bytes: Buffer, done: () => void): ReadableStream<Uint8Array> {
  let at = 0;
  const timer = setTimeout(() => {
    bytes = Buffer.alloc(0);
    done();
  }, LONGEST_HELD_MS);
  const end = () => {
    clearTimeout(timer);
    done();
  };
  return new ReadableStream(
    {
      pull(out) {
        if (at < bytes.length) {
          out.enqueue(bytes.subarray(at, at + SLICE));
          at += SLICE;
        } else {
          out.close();
          end();
        }
      },
      cancel: end,
    },
    { highWaterMark: 0 },
  );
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
    const done = await turn();
    if (!done) return c.json({ error: 'too many pictures at once' }, 429);
    // The reader may have left while it waited: then nobody is asked for it.
    if (c.req.raw.signal.aborted) {
      done();
      return c.body(null, 204);
    }
    try {
      const picture = await fetchPicture(given.u, pictures);
      c.header('Content-Type', picture.type);
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Cache-Control', 'private, max-age=86400');
      c.header('Content-Length', String(picture.bytes.length));
      return c.body(handed(picture.bytes, done));
    } catch (error) {
      done();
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
