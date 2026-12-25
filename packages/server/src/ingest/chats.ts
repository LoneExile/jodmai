/**
 * Keeps each message in its conversation of Talk. It is derived from the messages of a
 * thread and may be worked out again at any time; the callers hold the owner's lock.
 */
import { createHash } from 'node:crypto';
import { addressKey, untagged } from '@jodmai/core/address';
import { type ChatRef, chatFor } from '@jodmai/core/chat';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { ensurePeople } from './records.ts';

/** The longest key kept as it reads; an index takes no more, and a mail may name thousands. */
const LONGEST_KEY = 400;

const bounded = (key: string) =>
  key.length <= LONGEST_KEY
    ? key
    : `${key.slice(0, key.indexOf(':'))}:#${createHash('sha256').update(key).digest('hex')}`;

/** When the latest mail of each came, and the empty ones gone; what he chose for them stays. */
export async function refreshChats(trx: Db, chatIds: string[]): Promise<void> {
  if (chatIds.length === 0) return;
  await sql`
    update chats c set last_at = latest.at
      from (
        select chat_id, max(received_at) as at from messages
          where chat_id = any(${chatIds}::uuid[]) group by chat_id
      ) latest
      where c.id = latest.chat_id and c.last_at is distinct from latest.at
  `.execute(trx);
  await sql`
    delete from chats c
      where c.id = any(${chatIds}::uuid[])
        and not exists (select 1 from messages m where m.chat_id = c.id)
  `.execute(trx);
}

/** The owner's addresses, and who is behind each of the other ones. */
async function contacts(trx: Db, ownerId: string, addresses: { address: string; name?: string }[]) {
  const owned = await trx
    .selectFrom('addresses')
    .select('address')
    .where('owner_id', '=', ownerId)
    .execute();
  const me = new Set(owned.map((row) => row.address));
  const others = addresses.filter(({ address }) => {
    const key = addressKey(address);
    return !me.has(key) && !me.has(untagged(key));
  });
  // An address that was one of his when the mail came may have nobody behind it.
  await ensurePeople(trx, ownerId, others, false);
  const rows =
    others.length === 0
      ? []
      : await trx
          .selectFrom('person_addresses as a')
          .innerJoin('people as p', 'p.id', 'a.person_id')
          .select(['a.address_key', 'p.id', 'p.known', 'p.accepted'])
          .where('a.owner_id', '=', ownerId)
          .where('a.address_key', 'in', [...new Set(others.map((o) => addressKey(o.address)))])
          .execute();
  const people = new Map(
    rows.map((row) => [row.address_key, { id: row.id, known: row.known || row.accepted }]),
  );
  return {
    me,
    personFor(key: string) {
      const person = people.get(key);
      if (!person) throw new Error('a participant with nobody behind it');
      return person;
    },
  };
}

/** Places every message of a thread by the rules, the first one deciding for the rest. */
export async function assignThread(trx: Db, ownerId: string, threadId: string): Promise<void> {
  const rows = await trx
    .selectFrom('messages')
    .select([
      'id',
      'chat_id',
      'parent_id',
      'direction',
      'verified',
      'newcomer',
      'blind_copied',
      'from_addr',
      'received_at',
      'list_id',
      'list_unsubscribe',
      'precedence',
      'auto_submitted',
    ])
    .where('thread_id', '=', threadId)
    .where('owner_id', '=', ownerId)
    .orderBy('received_at')
    .orderBy('id')
    .execute();
  if (rows.length === 0) return;
  const participants = await trx
    .selectFrom('message_participants')
    .select(['message_id', 'role', 'address'])
    .where(
      'message_id',
      'in',
      rows.map((row) => row.id),
    )
    .orderBy('position')
    .execute();
  const lists = Map.groupBy(participants, (row) => row.message_id);
  const { me, personFor } = await contacts(trx, ownerId, [
    ...participants.filter((row) => row.role !== 'reply-to'),
    ...rows.flatMap((row) => (row.from_addr ? [{ address: row.from_addr }] : [])),
  ]);

  // The mail that began the thread speaks first: the one that hangs under no other.
  const present = new Set(rows.map((row) => row.id));
  const starter = rows.find((row) => !row.parent_id || !present.has(row.parent_id)) ?? rows[0];
  const ordered = [starter as (typeof rows)[number], ...rows.filter((row) => row !== starter)];
  const wrote = rows.some((row) => row.direction === 'out');
  let threadChat: ChatRef | null = null;
  const placed = ordered.map((row) => {
    const of = (role: string) =>
      (lists.get(row.id) ?? [])
        .filter((one) => one.role === role)
        .map(({ address }) => ({ address }));
    const chat = chatFor({
      direction: row.direction,
      authentic: row.verified,
      newcomer: row.newcomer,
      me,
      personFor,
      threadChat,
      inThreadHeWrote: wrote,
      mail: {
        from: row.from_addr ? { address: row.from_addr } : null,
        to: of('to'),
        cc: of('cc'),
        bcc: of('bcc'),
        listId: row.list_id,
        listUnsubscribe: row.list_unsubscribe,
        precedence: row.precedence,
        autoSubmitted: row.auto_submitted,
      },
    });
    // A mail that failed a check, or crashed in, does not speak for the thread.
    if (!threadChat && chat.kind !== 'unverified' && chat.kind !== 'newcomer') threadChat = chat;
    return { row, chat: { ...chat, key: bounded(chat.key) } };
  });

  const ids = new Map<string, string>();
  for (const { row, chat } of placed) {
    if (ids.has(chat.key)) continue;
    const { id } = await trx
      .insertInto('chats')
      .values({ owner_id: ownerId, key: chat.key, kind: chat.kind, last_at: row.received_at })
      .onConflict((conflict) =>
        conflict.columns(['owner_id', 'key']).doUpdateSet({ kind: chat.kind }),
      )
      .returning('id')
      .executeTakeFirstOrThrow();
    ids.set(chat.key, id);
    if (chat.memberIds.length > 0) {
      await trx
        .insertInto('chat_members')
        .values(
          chat.memberIds.map((person) => ({ chat_id: id, person_id: person, owner_id: ownerId })),
        )
        .onConflict((conflict) => conflict.doNothing())
        .execute();
    }
  }
  const touched = new Set<string>(ids.values());
  for (const { row, chat } of placed) {
    const id = ids.get(chat.key) as string;
    if (row.chat_id === id && row.blind_copied === chat.blindCopied) continue;
    if (row.chat_id) touched.add(row.chat_id);
    await trx
      .updateTable('messages')
      .set({ chat_id: id, blind_copied: chat.blindCopied })
      .where('id', '=', row.id)
      .execute();
  }
  await refreshChats(trx, [...touched]);
}
