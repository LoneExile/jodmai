/** What the owner does with a send: undo it, try again, vouch for it, give it up. */
import { nextOutbox } from '@jodmai/core/outbox-state';
import type { Db } from '../db/client.ts';
import { change, fault } from '../ingest/derived.ts';
import type { Log } from '../log.ts';
import type { SendMarkers } from './markers.ts';
import { held, moved, sent, takeBack } from './settle.ts';

/** Without markers the server is not set up to send: what is left over can still be undone. */
export type ActDeps = { db: Db; markers?: SendMarkers; log: Log; clock: () => Date };

/** Undo. False once the sender has taken the mail: then it may be on its way. */
export async function cancelSend(
  { db, markers, log, clock }: ActDeps,
  ownerId: string,
  outboxId: string,
): Promise<boolean> {
  const undone = await db.transaction().execute(async (trx) => {
    const send = await held(trx, ownerId, outboxId);
    if (!send || !nextOutbox(send.state, 'cancel')) return false;
    await takeBack(trx, send, 'cancel', clock());
    return true;
  });
  // For a database put back from before the undo. It is undone whether this is written or not.
  if (undone) {
    await markers?.write(outboxId, 'cancelled', clock()).catch((error) => {
      log.error(`the undo of a send could not be noted in the mail bucket: ${fault(error)}`);
    });
  }
  return undone;
}

/**
 * Sends again a mail that may not have gone, as it was: a new send, so that the old one stays
 * what it was. Asked twice it answers with the same new one. A failed mail is not sent this
 * way: its draft is open again, and is sent like any other, as it then stands.
 */
export async function resendSend(
  { db, clock }: ActDeps,
  ownerId: string,
  outboxId: string,
): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    const send = await held(trx, ownerId, outboxId);
    if (!send) return null;
    if (send.replaced_by) return send.replaced_by;
    // With its mail deleted there is nothing left that he asked to send.
    if (send.state !== 'unknown' || !send.message_id) return null;
    await trx
      .updateTable('outbox')
      .set({ state: moved(send.state, 'replace') })
      .where('id', '=', send.id)
      .execute();
    const now = clock();
    const { id } = await trx
      .insertInto('outbox')
      .values({
        owner_id: ownerId,
        draft_id: send.draft_id,
        draft_version: send.draft_version,
        message_id: send.message_id,
        blob: send.blob,
        from_address: send.from_address,
        send_after: now,
        next_at: now,
        first_tried_at: null,
        claimed_at: null,
        sent_at: null,
        code: null,
        reason: null,
        provider_message_id: null,
        replaced_by: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('outbox_recipients')
      .columns(['outbox_id', 'address'])
      .expression((eb) =>
        eb
          .selectFrom('outbox_recipients')
          .select([eb.val(id).as('outbox_id'), 'address'])
          .where('outbox_id', '=', send.id),
      )
      .execute();
    await trx.updateTable('outbox').set({ replaced_by: id }).where('id', '=', send.id).execute();
    if (send.message_id) await change(trx, ownerId, send.message_id);
    return id;
  });
}

/** His word that a mail of unknown fate arrived. */
export async function confirmSend(
  { db, clock }: ActDeps,
  ownerId: string,
  outboxId: string,
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const send = await held(trx, ownerId, outboxId);
    if (!send || !nextOutbox(send.state, 'confirm')) return false;
    await sent(trx, send, 'confirm', clock(), null);
    return true;
  });
}

/** Gives up a failed send: its mail goes, its draft stays. */
export async function discardSend(
  { db, clock }: ActDeps,
  ownerId: string,
  outboxId: string,
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const send = await held(trx, ownerId, outboxId);
    // One of unknown fate is not given up by itself: it may have gone.
    if (send?.state !== 'failed') return false;
    await takeBack(trx, send, 'discard', clock());
    return true;
  });
}
