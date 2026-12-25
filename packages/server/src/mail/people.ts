/**
 * Who is who: joined and parted on the owner's word alone, for a name is whatever its bearer
 * chose. The conversations that follow from it are worked out again.
 */
import { randomUUID } from 'node:crypto';
import { addressKey } from '@jodmai/core/address';
import type { Blocked, NotifyChoice } from '@jodmai/core/api';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { assignThread, bounded, refreshChats } from '../ingest/chats.ts';
import { change, lockOwner, ownerAddresses } from '../ingest/derived.ts';
import { labelId } from '../ingest/records.ts';

/** Every thread a mail of these addresses is in is placed again, each mail of it anew. */
async function place(trx: Db, ownerId: string, keys: string[]): Promise<void> {
  const { rows } = await sql<{ thread_id: string }>`
    select distinct m.thread_id from messages m
      where m.owner_id = ${ownerId} and (
        m.from_key = any(${keys}::text[]) or exists (
          select 1 from message_participants p
            where p.message_id = m.id and p.address_key = any(${keys}::text[])))
  `.execute(trx);
  for (const { thread_id: threadId } of rows) {
    await assignThread(trx, ownerId, threadId, { anew: true });
  }
}

/**
 * An address found to be the owner's: the threads its mail is in are taken out of their
 * conversations, for the indexer to place anew, a few at a time. A plus tag on one of his
 * addresses is still his.
 */
export async function unplaceOwn(trx: Db, ownerId: string, address: string): Promise<void> {
  const key = addressKey(address);
  const { rows } = await sql<{ chat_id: string }>`
    with theirs as (
      select distinct m.thread_id from message_participants p
        join messages m on m.id = p.message_id
        where p.owner_id = ${ownerId} and (p.address_key = ${key}
          or regexp_replace(p.address_key, '[+][^@]*@', '@') = ${key})
    ), were as (
      select m.id, m.chat_id from messages m join theirs using (thread_id)
        where m.chat_id is not null
        for update of m
    )
    update messages m set chat_id = null from were where m.id = were.id returning were.chat_id
  `.execute(trx);
  await refreshChats(trx, [...new Set(rows.map((row) => row.chat_id))]);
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
  // By who is in them: the key of a conversation of many does not name them.
  const { rows } = await sql<{ key: string; members: string[] }>`
    select c.key, array_agg(k.person_id::text) as members
      from chats c join chat_members k on k.chat_id = c.id
      where c.owner_id = ${ownerId}
        and c.id in (select chat_id from chat_members where person_id = ${fromId})
      group by c.id, c.key
  `.execute(trx);
  const members = new Map(rows.map((row) => [row.key, row.members]));
  const prefs = await trx
    .selectFrom('chat_prefs')
    .selectAll()
    .where('owner_id', '=', ownerId)
    // Also of one with no mail at present, whose key names its people.
    .where((eb) =>
      eb.or([
        eb('key', 'like', `%${fromId}%`),
        eb('key', 'in', members.size > 0 ? [...members.keys()] : [null]),
      ]),
    )
    .execute();
  for (const pref of prefs) {
    const colon = pref.key.indexOf(':');
    const ids = members.get(pref.key) ?? pref.key.slice(colon + 1).split(',');
    const renamed = [...new Set(ids.map((id) => (id === fromId ? intoId : id)))].sort();
    await trx
      .insertInto('chat_prefs')
      .values({ ...pref, key: bounded(`${pref.key.slice(0, colon + 1)}${renamed.join(',')}`) })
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

/** The latest mail of each conversation, or of each thread, that these belong to is told of. */
async function told(trx: Db, ownerId: string, keys: string[]): Promise<void> {
  const { rows } = await sql<{ id: string }>`
    select distinct on (coalesce(m.chat_id, m.thread_id)) m.id from messages m
      where m.owner_id = ${ownerId} and m.from_key = any(${keys}::text[])
      order by coalesce(m.chat_id, m.thread_id), m.received_at desc
  `.execute(trx);
  for (const { id } of rows) await change(trx, ownerId, id);
}

/** The owner says he knows them. False when they are not his. */
export async function acceptPerson(trx: Db, ownerId: string, personId: string): Promise<boolean> {
  await lockOwner(trx, ownerId);
  if (!(await personOf(trx, ownerId, personId))) return false;
  await trx.updateTable('people').set({ accepted: true }).where('id', '=', personId).execute();
  const keys = await addressesOf(trx, personId);
  // Mail that claims to be them and fails the check no longer stands with theirs.
  await place(trx, ownerId, keys);
  await told(trx, ownerId, keys);
  return true;
}

/**
 * Their mail is kept, in junk, and rings no phone. False when they are not the owner's, or
 * are the owner.
 */
export async function blockPerson(trx: Db, ownerId: string, personId: string): Promise<boolean> {
  await lockOwner(trx, ownerId);
  if (!(await personOf(trx, ownerId, personId))) return false;
  const keys = await addressesOf(trx, personId);
  const mine = await ownerAddresses(trx, ownerId);
  if (keys.some(mine)) return false;
  await trx.updateTable('people').set({ blocked: true }).where('id', '=', personId).execute();
  const junk = await labelId(trx, ownerId, { system: 'junk' });
  await sql`
    insert into message_labels (message_id, label_id, owner_id, by_block)
      select m.id, ${junk}, m.owner_id, true from messages m
        where m.owner_id = ${ownerId} and m.direction = 'in' and m.from_key = any(${keys}::text[])
    on conflict do nothing
  `.execute(trx);
  await told(trx, ownerId, keys);
  return true;
}

/**
 * The owner lets them in again. What their being blocked had put in junk goes back to where
 * it was; what was spam anyway, or he reported himself, stays. False when they are not his.
 */
export async function unblockPerson(trx: Db, ownerId: string, personId: string): Promise<boolean> {
  await lockOwner(trx, ownerId);
  if (!(await personOf(trx, ownerId, personId))) return false;
  await trx.updateTable('people').set({ blocked: false }).where('id', '=', personId).execute();
  const keys = await addressesOf(trx, personId);
  await sql`
    delete from message_labels l using messages m
      where l.message_id = m.id and l.by_block
        and m.owner_id = ${ownerId} and m.from_key = any(${keys}::text[])
  `.execute(trx);
  await told(trx, ownerId, keys);
  return true;
}

/** Everybody he has blocked, by name. */
export async function blockedPeople(db: Db, ownerId: string): Promise<Blocked[]> {
  const rows = await db
    .selectFrom('people as p')
    .innerJoin('person_addresses as a', 'a.person_id', 'p.id')
    .select(['p.id', 'p.name', 'a.address'])
    .where('p.owner_id', '=', ownerId)
    .where('p.blocked', '=', true)
    .orderBy('a.address')
    .execute();
  const people = new Map<string, Blocked>();
  for (const { id, name, address } of rows) {
    const person = people.get(id);
    if (person) person.addresses.push(address);
    else people.set(id, { id, name, addresses: [address] });
  }
  return [...people.values()].sort((a, b) =>
    (a.name || a.addresses[0] || '').localeCompare(b.name || b.addresses[0] || ''),
  );
}

/**
 * Where the owner moves a conversation and whether it rings. A sender is moved as a person,
 * wherever they write from; a list or a group as itself. False when it is not his.
 */
export async function chooseForChat(
  trx: Db,
  ownerId: string,
  chatId: string,
  { lane, notify }: { lane?: 'people' | 'updates'; notify?: NotifyChoice | null },
): Promise<boolean> {
  await lockOwner(trx, ownerId);
  const chat = await trx
    .selectFrom('chats')
    .select(['key', 'kind'])
    .where('id', '=', chatId)
    .where('owner_id', '=', ownerId)
    .executeTakeFirst();
  if (!chat) return false;
  const category: 'person' | 'update' | undefined =
    lane && (lane === 'people' ? 'person' : 'update');
  const aSender = chat.kind === 'direct' || chat.kind === 'update';
  if (category && aSender) {
    await trx
      .updateTable('people')
      .set({ category_override: category })
      .where(
        'id',
        'in',
        trx.selectFrom('chat_members').select('person_id').where('chat_id', '=', chatId),
      )
      .execute();
  }
  const prefs = {
    ...(category && { category: aSender ? null : category }),
    ...(notify !== undefined && { notify }),
  };
  if (Object.keys(prefs).length > 0) {
    await trx
      .insertInto('chat_prefs')
      .values({ owner_id: ownerId, key: chat.key, ...prefs })
      .onConflict((conflict) => conflict.columns(['owner_id', 'key']).doUpdateSet(prefs))
      .execute();
  }
  const latest = await trx
    .selectFrom('messages')
    .select('id')
    .where('chat_id', '=', chatId)
    .orderBy('received_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (latest) await change(trx, ownerId, latest.id);
  return true;
}
