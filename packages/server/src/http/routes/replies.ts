/** Reply, reply to all and forward: each starts a draft made from the message. */
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { readDraft } from '../../outbox/drafts.ts';
import { replyDraft } from '../../outbox/reply-draft.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';
import { refused } from './drafts.ts';

const MODES = ['all', 'sender', 'forward'] as const;

export function replyRoutes({ db, blobs, reader, log }: Deps): Hono<Env> {
  const routes = new Hono<Env>();

  routes.post('/replies', async (c) => {
    const { messageId, mode, timeZone } = await jsonBody(c);
    const chosen = MODES.find((known) => known === mode);
    if (typeof messageId !== 'string' || !isId(messageId) || !chosen) {
      return c.json({ error: 'a message and a mode are needed' }, 400);
    }
    try {
      const request = {
        messageId,
        mode: chosen,
        ...(typeof timeZone === 'string' && timeZone.length <= 64 && { timeZone }),
      };
      const id = await replyDraft({ db, blobs, reader, log }, c.var.user.id, request);
      return c.json(await readDraft(db, c.var.user.id, id), 201);
    } catch (error) {
      return refused(c, error);
    }
  });

  return routes;
}
