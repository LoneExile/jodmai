/** Applies what the provider says became of sent mail to the send it speaks of. */
import { setTimeout as sleep } from 'node:timers/promises';
import type { DeliveryEvent, EventSource } from '@jodmai/providers/types';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { change, fault, lockOwner } from '../ingest/derived.ts';
import type { Log } from '../log.ts';
import { queueProblem } from '../push/queue.ts';
import { sent } from './settle.ts';

export type EventDeps = { db: Db; log: Log; clock: () => Date };

const HOUR_MS = 60 * 60_000;
/** A clock a little ahead of ours still counts as after the send. */
const SKEW_MS = 5 * 60_000;
const LOOK_MS = 30_000;
const MOST = 100;

/** Which news may replace which: a late "deferred" says nothing after an end. */
const WEIGHT = {
  pending: 0,
  queued: 0,
  deferred: 1,
  delivered: 2,
  failed: 2,
  suppressed: 2,
  bounced: 2,
  complained: 3,
};
const STATE = {
  delivered: 'delivered',
  deferred: 'deferred',
  bounced: 'bounced',
  failed: 'failed',
  rejected: 'suppressed',
  complained: 'complained',
} as const;
/** The provider had the mail: whatever became of it, it left this server. */
const PROVES_SENT = new Set(['delivered', 'deferred', 'bounced', 'complained']);
const BAD = new Set(['bounced', 'failed', 'rejected', 'complained']);

/**
 * The send an event speaks of: by the provider's id, or, where that was never heard, the one
 * send of that sender, recipient and subject taken within the hour before.
 */
async function sendOf(db: Db, event: DeliveryEvent) {
  const id = event.providerMessageId.replace(/^<|>$/g, '');
  const about = db
    .selectFrom('outbox as o')
    .innerJoin('outbox_recipients as r', 'r.outbox_id', 'o.id')
    .select(['o.id', 'o.owner_id'])
    .where(sql<string>`lower(r.address)`, '=', event.recipient.toLowerCase());
  const known = await about
    .where(sql<string>`trim(both '<>' from o.provider_message_id)`, '=', id)
    .executeTakeFirst();
  if (known) return known;
  if (!event.from || event.subject === undefined) return undefined;
  const fitting = await about
    .innerJoin('messages as m', 'm.id', 'o.message_id')
    .where(sql<string>`lower(o.from_address)`, '=', event.from.toLowerCase())
    .where('m.subject', '=', event.subject)
    .where('o.state', 'in', ['unknown', 'sent'])
    .where('o.claimed_at', '>=', new Date(event.at.getTime() - HOUR_MS))
    .where('o.claimed_at', '<=', new Date(event.at.getTime() + SKEW_MS))
    .limit(2)
    .execute();
  return fitting.length === 1 ? fitting[0] : undefined;
}

export async function applyEvent({ db, clock }: EventDeps, event: DeliveryEvent): Promise<void> {
  const about = await sendOf(db, event);
  await db.transaction().execute(async (trx) => {
    // The owner first, as everywhere: writing the event down holds the send's row.
    if (about) await lockOwner(trx, about.owner_id);
    const fresh = await trx
      .insertInto('provider_events')
      .values({ id: event.id, outbox_id: about?.id ?? null })
      .onConflict((conflict) => conflict.column('id').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!fresh || !about) return;
    const send = await trx
      .selectFrom('outbox')
      .selectAll()
      .where('id', '=', about.id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (send.state === 'unknown' && PROVES_SENT.has(event.type)) {
      await sent(trx, send, 'confirm', clock(), event.providerMessageId);
    }
    const recipient = await trx
      .selectFrom('outbox_recipients')
      .select(['address', 'state'])
      .where('outbox_id', '=', send.id)
      .where(sql<string>`lower(address)`, '=', event.recipient.toLowerCase())
      .executeTakeFirstOrThrow();
    const state = STATE[event.type];
    if (WEIGHT[state] < WEIGHT[recipient.state]) return;
    await trx
      .updateTable('outbox_recipients')
      .set({ state, detail: event.detail ?? null })
      .where('outbox_id', '=', send.id)
      .where('address', '=', recipient.address)
      .execute();
    if (!send.message_id) return;
    if (BAD.has(event.type)) await queueProblem(trx, send.owner_id, send.message_id, clock());
    await change(trx, send.owner_id, send.message_id);
  });
}

/** Takes what waits, applies each, and acknowledges it once written down. */
export async function pullEvents(deps: EventDeps & { events: EventSource }): Promise<number> {
  const waiting = await deps.events.pull(MOST);
  for (const event of waiting) {
    await applyEvent(deps, event);
    await deps.events.ack(event);
  }
  return waiting.length;
}

export async function runEvents(
  deps: EventDeps & { events: EventSource },
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    try {
      if ((await pullEvents(deps)) === MOST) continue;
    } catch (error) {
      deps.log.error(`taking delivery events failed: ${fault(error)}`);
    }
    await sleep(LOOK_MS, undefined, { signal }).catch(() => {});
  }
}
