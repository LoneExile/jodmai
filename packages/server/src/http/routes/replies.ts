/**
 * Reply, reply to all and forward, of a message or of a conversation: each starts a draft
 * made from the message, and can be asked beforehand whom it would go to.
 */
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { replyTarget } from '../../mail/conversations.ts';
import { readDraft } from '../../outbox/drafts.ts';
import { replyAddress, replyDraft } from '../../outbox/reply-draft.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';
import { refused, replaced } from './drafts.ts';

const MODES = ['all', 'sender', 'forward'] as const;

export function replyRoutes({ db, blobs, reader, log }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  const deps = { db, blobs, reader, log };

  /** The message meant: the one named, else the one a conversation is answered by. */
  async function meant(ownerId: string, messageId: unknown, chatId: unknown) {
    if (messageId !== undefined) {
      return typeof messageId === 'string' && isId(messageId) ? messageId : null;
    }
    if (typeof chatId !== 'string' || !isId(chatId)) return null;
    return await replyTarget(db, ownerId, chatId);
  }

  routes.get('/replies', async (c) => {
    const { messageId, chatId, mode = 'all' } = c.req.query();
    const chosen = MODES.find((known) => known === mode);
    const id = chosen && (await meant(c.var.user.id, messageId, chatId));
    if (!chosen || !id) return c.json({ error: 'a message or a conversation is needed' }, 400);
    try {
      return c.json(await replyAddress(deps, c.var.user.id, { messageId: id, mode: chosen }));
    } catch (error) {
      return refused(c, error);
    }
  });

  routes.post('/replies', async (c) => {
    const { messageId, chatId, mode, timeZone, apart, replaces } = await jsonBody(c);
    const chosen = MODES.find((known) => known === mode);
    const id = chosen && (await meant(c.var.user.id, messageId, chatId));
    const old = replaced(replaces);
    if (!chosen || !id || old === null) {
      return c.json({ error: 'a message or a conversation, and a mode, are needed' }, 400);
    }
    try {
      const request = {
        messageId: id,
        mode: chosen,
        apart: apart === true,
        ...(typeof timeZone === 'string' && timeZone.length <= 64 && { timeZone }),
        ...(old && { replaces: old }),
      };
      const draft = await replyDraft(deps, c.var.user.id, request);
      return c.json(await readDraft(db, c.var.user.id, draft), 201);
    } catch (error) {
      return refused(c, error);
    }
  });

  return routes;
}
