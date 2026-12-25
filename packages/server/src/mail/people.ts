/**
 * Who is who: joined and parted on the owner's word alone, for a name is whatever its bearer
 * chose. The conversations that follow from it are worked out again.
 */
import { randomUUID } from 'node:crypto';
import { addressKey } from '@jodmai/core/address';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { assignThread } from '../ingest/chats.ts';
import { lockOwner } from '../ingest/derived.ts';

/** Every thread a mail of these addresses is in is placed again. */
async function place(trx: Db, ownerId: string, keys: string[]): Promise<void> {
  const { rows } = await sql<{ thread_id: string }>`
    select distinct m.thread_id from messages m
      where m.owner_id = ${ownerId} and (
        m.from_key = any(${keys}::text[]) or exists (
          select 1 from message_participants p
            where p.message_id = m.id and p.address_key = any(${keys}::text[])))
  `.execute(trx);
  for (const { thread_id: threadId } of rows) await assignThread(trx, ownerId, threadId);
}

const personOf = (trx: Db, ownerId: string, id: string) =>
  trx
    .selectFrom('people')
    .selectAll()
    .where('id', '=', id)
    .where('owner_id', '=', ownerId)
    .forUpdate()
    .executeTakeFirst();

const addressesOf = async (trx: Db, personId: string) =>
  (
    await trx
      .selectFrom('person_addresses')
      .select('address_key')
      .where('person_id', '=', personId)
      .execute()
  ).map((row) => row.address_key);

/** What he chose for the conversations of the one person holds for those of the other. */
async function movePrefs(trx: Db, ownerId: string, fromId: string, intoId: string): Promise<void> {
  const prefs = await trx
    .selectFrom('chat_prefs')
    .selectAll()
    .where('owner_id', '=', ownerId)
    .where('key', 'like', `%${fromId}%`)
    .execute();
  for (const pref of prefs) {
    const colon = pref.key.indexOf(':');
    const ids = pref.key.slice(colon + 1).split(',');
    const renamed = [...new Set(ids.map((id) => (id === fromId ? intoId : id)))].sort();
    await trx
      .insertInto('chat_prefs')
      .values({ ...pref, key: `${pref.key.slice(0, colon + 1)}${renamed.join(',')}` })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    await trx
      .deleteFrom('chat_prefs')
      .where('owner_id', '=', ownerId)
      .where('key', '=', pref.key)
      .execute();
  }
}

/** Makes one person of two. False when either is not the owner's. */
export async function mergePeople(
  trx: Db,
  ownerId: string,
  intoId: string,
  fromId: string,
): Promise<boolean> {
  await lockOwner(trx, ownerId);
  if (intoId === fromId) return false;
  const into = await personOf(trx, ownerId, intoId);
  const from = await personOf(trx, ownerId, fromId);
  if (!into || !from) return false;
  const moved = await addressesOf(trx, fromId);
  await trx
    .updateTable('person_addresses')
    .set({ person_id: intoId, manual: true })
    .where('person_id', '=', fromId)
    .execute();
  // What he said of either holds for the one they are.
  await trx
    .updateTable('people')
    .set({
      name: into.name || from.name,
      name_locked: into.name_locked || from.name_locked,
      known: into.known || from.known,
      accepted: into.accepted || from.accepted,
      blocked: into.blocked || from.blocked,
      images_allowed: into.images_allowed || from.images_allowed,
      notify: into.notify ?? from.notify,
      category_override: into.category_override ?? from.category_override,
    })
    .where('id', '=', intoId)
    .execute();
  await movePrefs(trx, ownerId, fromId, intoId);
  await trx.deleteFrom('people').where('id', '=', fromId).execute();
  await place(trx, ownerId, moved);
  return true;
}

/**
 * Makes a person of their own of one address of somebody with several. Their id, or null
 * when there is nothing to part.
 */
export async function splitAddress(
  trx: Db,
  ownerId: string,
  personId: string,
  address: string,
): Promise<string | null> {
  await lockOwner(trx, ownerId);
  const person = await personOf(trx, ownerId, personId);
  const key = addressKey(address);
  const held = person ? await addressesOf(trx, personId) : [];
  if (!person || held.length < 2 || !held.includes(key)) return null;
  const id = randomUUID();
  // The name it last wrote under, if it ever wrote.
  const wrote = await trx
    .selectFrom('messages')
    .select('from_name')
    .where('owner_id', '=', ownerId)
    .where('from_key', '=', key)
    .where('from_name', 'is not', null)
    .orderBy('received_at', 'desc')
    .executeTakeFirst();
  await trx
    .insertInto('people')
    .values({
      id,
      owner_id: ownerId,
      name: wrote?.from_name ?? '',
      known: person.known,
      accepted: person.accepted,
      blocked: person.blocked,
      notify: person.notify,
      category_override: person.category_override,
    })
    .execute();
  await trx
    .updateTable('person_addresses')
    .set({ person_id: id, manual: true })
    .where('owner_id', '=', ownerId)
    .where('address_key', '=', key)
    .execute();
  await place(trx, ownerId, held);
  return id;
}
