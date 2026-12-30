import { ACTIONS, type Action, FOLDERS, type Target } from '@jodmai/core/api';
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { fault } from '../../ingest/derived.ts';
import { act } from '../../mail/actions.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

/** More than a screen of mail can be chosen at once. */
const MOST = 500;

function target(value: unknown): Target | null {
  if (typeof value !== 'object' || value === null) return null;
  const { messageIds, threadId, folder, chatId, lane, ...rest } = value as Record<string, unknown>;
  const given = [messageIds, threadId, chatId, lane].filter((part) => part !== undefined);
  if (given.length !== 1 || Object.keys(rest).length > 0) return null;
  if (threadId !== undefined) {
    const seen = FOLDERS.find((known) => known === folder);
    return typeof threadId === 'string' && isId(threadId) && seen
      ? { threadId, folder: seen }
      : null;
  }
  if (folder !== undefined) return null;
  if (chatId !== undefined) {
    return typeof chatId === 'string' && isId(chatId) ? { chatId } : null;
  }
  if (lane !== undefined) return lane === 'updates' ? { lane } : null;
  const ids = messageIds as unknown[];
  const sound =
    Array.isArray(ids) &&
    ids.length <= MOST &&
    ids.every((id) => typeof id === 'string' && isId(id));
  return sound ? { messageIds: ids as string[] } : null;
}

export function actionRoutes({ db, send, log, clock }: Deps): Hono<Env> {
  const routes = new Hono<Env>();

  routes.post('/actions', async (c) => {
    const body = await jsonBody(c);
    const chosen = target(body.target);
    const action = ACTIONS.find((known) => known === body.action) as Action | undefined;
    const { labelId, upTo } = body;
    const labelled = action === 'label' || action === 'unlabel';
    const label = typeof labelId === 'string' && isId(labelId) ? labelId : undefined;
    if (!chosen || !action || labelled !== (label !== undefined)) {
      return c.json({ error: 'a target, an action and, to label, a labelId are needed' }, 400);
    }
    // The last change the page has seen: nothing that came after it is touched.
    if (typeof upTo !== 'number' || !Number.isSafeInteger(upTo) || upTo < 0) {
      return c.json({ error: 'upTo must be the number of the last change seen' }, 400);
    }
    const request = {
      target: chosen,
      action,
      upTo,
      ...(label && { labelId: label }),
      ...(body.undo === true && { undo: true as const }),
    };
    const done = await act(db, c.var.user.id, request);
    if (!done) return c.json({ error: 'no such label' }, 404);
    const { cancelled, ...answer } = done;
    // For a database put back from before: it would send what was deleted.
    for (const outboxId of cancelled) {
      await send?.markers.write(outboxId, 'cancelled', clock()).catch((error) => {
        log.error(`a deleted send could not be noted in the mail bucket: ${fault(error)}`);
      });
    }
    return c.json(answer);
  });

  return routes;
}
