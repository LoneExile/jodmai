/** What becomes of a send and of its mail and draft. All under the caller's hold of the owner. */
import { nextOutbox, type OutboxEvent, type OutboxState } from '@jodmai/core/outbox-state';
import type { Selectable } from 'kysely';
import type { Db } from '../db/client.ts';
import type { DB } from '../db/schema.ts';
import { change, lockOwner } from '../ingest/derived.ts';
import { writtenTo } from '../ingest/outgoing.ts';
import { idKey } from '../ingest/prepare.ts';
import { unsendMail } from '../ingest/thread.ts';
import { queueProblem } from '../push/queue.ts';

export type Send = Selectable<DB['outbox']>;

/** The send, held together with all of its owner's mail; nobody else's is found. */
export async function held(trx: Db, ownerId: string, outboxId: string): Promise<Send | undefined> {
  await lockOwner(trx, ownerId);
  return trx
    .selectFrom('outbox')
    .selectAll()
    .where('id', '=', outboxId)
    .where('owner_id', '=', ownerId)
    .forUpdate()
    .executeTakeFirst();
}

export function moved(state: OutboxState, event: OutboxEvent): OutboxState {
  const next = nextOutbox(state, event);
  if (!next) throw new Error(`a send cannot ${event} when it is ${state}`);
  return next;
}

/** A stored file nothing may use any longer; the sweep drops it if nothing does. */
export const unused = (trx: Db, blobs: string[], now: Date) =>
  blobs.length === 0
    ? Promise.resolve()
    : trx.updateTable('blobs').set({ unused_since: now }).where('sha256', 'in', blobs).execute();

/** It did not go and will not: its mail leaves the conversation; a draft of it stays. */
export async function takeBack(
  trx: Db,
  send: Send,
  event: 'cancel' | 'withdraw' | 'discard' | 'replace',
  now: Date,
): Promise<void> {
  await trx
    .updateTable('outbox')
    .set({ state: moved(send.state, event) })
    .where('id', '=', send.id)
    .execute();
  if (send.message_id) {
    await unsendMail(trx, send.owner_id, send.message_id);
    await change(trx, send.owner_id, send.message_id);
  }
  await unused(trx, [send.blob], now);
}

/** It has gone: the draft is done with, and those it went to are people he writes to. */
export async function sent(
  trx: Db,
  send: Send,
  event: 'accept' | 'confirm',
  now: Date,
  providerMessageId: string | null,
): Promise<void> {
  await trx
    .updateTable('outbox')
    .set({
      state: moved(send.state, event),
      sent_at: now,
      provider_message_id: providerMessageId,
      code: null,
      reason: null,
    })
    .where('id', '=', send.id)
    .execute();
  const { message_id: messageId, owner_id: ownerId } = send;
  if (messageId) {
    // The id the world knows the mail by, which replies to it will name.
    const wireId = providerMessageId?.replace(/^<|>$/g, '');
    if (wireId) {
      await trx
        .updateTable('messages')
        .set({ wire_id: idKey(wireId) })
        .where('id', '=', messageId)
        .execute();
    }
    await writtenTo(trx, ownerId, messageId);
    await change(trx, ownerId, messageId);
  }
  const files = await trx
    .selectFrom('draft_files')
    .select('blob')
    .where('draft_id', '=', send.draft_id)
    .where('owner_id', '=', ownerId)
    .execute();
  await trx
    .deleteFrom('drafts')
    .where('id', '=', send.draft_id)
    .where('owner_id', '=', ownerId)
    .execute();
  await unused(
    trx,
    files.map((file) => file.blob),
    now,
  );
}

/** It did not go, or may not have: he is told so. */
export async function notSent(
  trx: Db,
  send: Send,
  event: 'refuse' | 'give_up' | 'lose',
  now: Date,
  why: { code?: string; reason: string },
): Promise<void> {
  await trx
    .updateTable('outbox')
    .set({
      state: moved(send.state, event),
      code: why.code ?? null,
      reason: why.reason.slice(0, 500),
    })
    .where('id', '=', send.id)
    .execute();
  if (!send.message_id) return;
  await queueProblem(trx, send.owner_id, send.message_id, now);
  await change(trx, send.owner_id, send.message_id);
}
