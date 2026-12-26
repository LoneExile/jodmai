/** The record of mail on its way out: it is shown in its conversation from the start. */
import { randomUUID } from 'node:crypto';
import { addressKey } from '@jodmai/core/address';
import type { Db } from '../db/client.ts';
import type { MailReader } from '../mail/reader.ts';
import { placeForged } from './chats.ts';
import { change, ownerAddresses, sentArrival, writeParts } from './derived.ts';
import { prepare } from './prepare.ts';
import { ensurePeople } from './records.ts';
import { newThread, placeMail } from './thread.ts';

/**
 * Makes the message of a mail queued here, under the caller's hold of the owner. Who it goes
 * to is not yet written to: that is settled when it has gone.
 */
export async function recordOutgoing(
  trx: Db,
  reader: MailReader,
  ownerId: string,
  send: {
    raw: Uint8Array;
    blob: string;
    answers: string | null;
    leaving: string | null;
    at: Date;
  },
): Promise<string> {
  const mine = await ownerAddresses(trx, ownerId);
  const mail = await reader.parse(send.raw, undefined);
  const prepared = await prepare(mail, sentArrival(send.blob, send.at), mine);
  const id = randomUUID();
  const { seq } = await change(trx, ownerId, id);
  const thread = await newThread(trx, ownerId, {
    topic: prepared.message.topic,
    receivedAt: send.at,
  });
  await trx
    .insertInto('messages')
    .values({
      ...prepared.message,
      id,
      owner_id: ownerId,
      thread_id: thread,
      direction: 'out',
      mine: true,
      verified: true,
      answers_id: send.answers,
      leaving: send.leaving,
      seen: true,
      derived_error: null,
      failing_since: null,
      created_seq: seq,
    })
    .execute();
  await writeParts(trx, ownerId, id, prepared, mine, undefined, true);
  await placeMail(trx, ownerId, id);
  return id;
}

/** It has gone: those it was sent to are people he has written to. */
export async function writtenTo(trx: Db, ownerId: string, messageId: string): Promise<void> {
  const { leaving } = await trx
    .selectFrom('messages')
    .select('leaving')
    .where('id', '=', messageId)
    .executeTakeFirstOrThrow();
  const people = await trx
    .selectFrom('message_participants')
    .select(['address'])
    .where('message_id', '=', messageId)
    .where('role', 'in', ['to', 'cc', 'bcc'])
    .execute();
  const mine = await ownerAddresses(trx, ownerId);
  const written = people.filter((one) => !mine(one.address) && addressKey(one.address) !== leaving);
  await ensurePeople(trx, ownerId, written, true);
  await placeForged(trx, ownerId, written);
}
