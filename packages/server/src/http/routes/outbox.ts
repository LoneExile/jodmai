/** What the owner does with a send: undo, send again, say it arrived, give it up. */
import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { cancelSend, confirmSend, discardSend, resendSend } from '../../outbox/actions.ts';
import type { Env } from '../env.ts';
import { isId } from '../params.ts';

/** Too late, or done already: the page loads the mail anew and shows where it stands. */
const NOT_NOW = { error: 'not now' };

export function outboxRoutes({ db, log, clock, send }: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  const actor = { db, log, clock, ...(send && { markers: send.markers }) };
  const does = { cancel: cancelSend, confirm: confirmSend, discard: discardSend };

  routes.post('/outbox/:id/:action', async (c) => {
    const { id, action } = c.req.param();
    if (!isId(id)) return c.json({ error: 'not found' }, 404);
    if (action === 'resend') {
      // Without a sender it would wait for ever.
      if (!send) return c.json({ error: 'sending is not set up on this server' }, 503);
      const outboxId = await resendSend(actor, c.var.user.id, id);
      return outboxId ? c.json({ outboxId }) : c.json(NOT_NOW, 409);
    }
    const act = Object.hasOwn(does, action) ? does[action as keyof typeof does] : undefined;
    if (!act) return c.json({ error: 'not found' }, 404);
    return (await act(actor, c.var.user.id, id)) ? c.json({}) : c.json(NOT_NOW, 409);
  });

  return routes;
}
