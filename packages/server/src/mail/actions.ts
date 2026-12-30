/**
 * What the owner does to mail. It touches only what he could have seen: nothing that came
 * after the change he names, so a mail arriving as he archives a conversation stays.
 */
import type { ActionRequest } from '@jodmai/core/api';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { change, lockOwner } from '../ingest/derived.ts';
import { labelId as systemLabel } from '../ingest/records.ts';
import { removeMail } from '../ingest/thread.ts';
import { latestSeq } from './changes.ts';
import { folders, shownOf } from './queries.ts';
import { teach, unteach } from './spam.ts';

type Chosen = { id: string; direction: string };
type System = 'inbox' | 'junk' | 'trash';

async function choose(
  trx: Db,
  ownerId: string,
  { target, action, upTo }: ActionRequest,
): Promise<Chosen[]> {
  const where =
    'messageIds' in target
      ? sql<boolean>`m.id = any(${target.messageIds}::uuid[])`
      : 'threadId' in target
        ? await shownOf(trx, ownerId, target, target.folder, upTo, action)
        : 'chatId' in target
          ? await shownOf(trx, ownerId, target, 'inbox', upTo, action)
          : (await folders(trx, ownerId)).shows.updates;
  const { rows } = await sql<Chosen>`
    select m.id, m.direction from messages m
      where m.owner_id = ${ownerId} and m.created_seq <= ${upTo} and ${where}
      order by m.received_at, m.id
      for update
  `.execute(trx);
  return rows;
}

/** Puts a label on messages; returns those that did not carry it. */
async function add(trx: Db, ownerId: string, label: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const added = await trx
    .insertInto('message_labels')
    .values(ids.map((id) => ({ message_id: id, label_id: label, owner_id: ownerId })))
    .onConflict((conflict) => conflict.columns(['message_id', 'label_id']).doNothing())
    .returning('message_id')
    .execute();
  return added.map((row) => row.message_id);
}

/** Takes a label off messages; returns those that carried it. */
async function remove(trx: Db, label: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const removed = await trx
    .deleteFrom('message_labels')
    .where('label_id', '=', label)
    .where('message_id', 'in', ids)
    .returning('message_id')
    .execute();
  return removed.map((row) => row.message_id);
}

async function mark(
  trx: Db,
  column: 'seen' | 'starred',
  value: boolean,
  ids: string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const marked = await trx
    .updateTable('messages')
    .set({ [column]: value })
    .where('id', 'in', ids)
    .where(column, '!=', value)
    .returning('id')
    .execute();
  return marked.map((row) => row.id);
}

/**
 * Removes messages from the bin for good. The record of each delivery stays, so that no copy
 * of it comes back; its bytes are dropped a month later (see `sweep.ts`).
 */
async function purge(
  trx: Db,
  ownerId: string,
  chosen: Chosen[],
  cancelled: string[],
): Promise<string[]> {
  const bin = await systemLabel(trx, ownerId, { system: 'trash' });
  const binned = await trx
    .selectFrom('message_labels')
    .select('message_id')
    .where('label_id', '=', bin)
    .where(
      'message_id',
      'in',
      chosen.map((m) => m.id),
    )
    .execute();
  const ids = binned.map((row) => row.message_id);
  if (ids.length === 0) return [];
  // The bytes of the message and of every copy of it that was taken in.
  const { rows } = await sql<{ blob: string }>`
    select blob from messages where id = any(${ids}::uuid[])
    union select blob from deliveries where message_ref = any(${ids}::uuid[])
  `.execute(trx);
  // What failed on the way in is not tried again: the owner is done with it.
  await trx
    .updateTable('deliveries')
    .set({ state: 'indexed', error: null })
    .where('message_ref', 'in', ids)
    .where('state', '!=', 'indexed')
    .execute();
  // A send still waiting goes with its mail: what is deleted for good must not go out after.
  // With the mail of one of unknown fate, nothing is left to decide of it either.
  const waiting = await trx
    .updateTable('outbox')
    .set({ state: 'cancelled' })
    .where('message_id', 'in', ids)
    .where('state', 'in', ['queued', 'unknown'])
    .returning('id')
    .execute();
  cancelled.push(...waiting.map((send) => send.id));
  await removeMail(trx, ownerId, ids);
  await sql`
    update blobs b set unused_since = now()
      where b.sha256 = any(${rows.map((row) => row.blob)}::text[])
        and not exists (select 1 from messages m where m.blob = b.sha256)
  `.execute(trx);
  return ids;
}

/** The latest mail of those chosen. */
function latest(chosen: Chosen[], direction?: 'in'): string[] {
  const mails = direction ? chosen.filter((m) => m.direction === direction) : chosen;
  return mails.slice(-1).map((m) => m.id);
}

async function apply(
  trx: Db,
  ownerId: string,
  request: ActionRequest,
  chosen: Chosen[],
  cancelled: string[],
) {
  const all = chosen.map((m) => m.id);
  const incoming = chosen.filter((m) => m.direction === 'in').map((m) => m.id);
  const of = (system: System) => systemLabel(trx, ownerId, { system });
  const inThread = 'threadId' in request.target || 'chatId' in request.target;
  switch (request.action) {
    case 'read':
      return mark(trx, 'seen', true, all);
    // A conversation is unread by its latest mail; so is it starred.
    case 'unread':
      return mark(trx, 'seen', false, inThread ? latest(chosen, 'in') : all);
    case 'star':
      return mark(trx, 'starred', true, inThread ? latest(chosen) : all);
    case 'unstar':
      return mark(trx, 'starred', false, all);
    case 'archive':
      return remove(trx, await of('inbox'), all);
    case 'trash':
      return add(trx, ownerId, await of('trash'), all);
    // Out of the bin, back to where it was.
    case 'restore':
      return remove(trx, await of('trash'), all);
    // Junk is shown nowhere else, so where it was stays: `unjunk` puts it back exactly.
    case 'junk':
      return add(trx, ownerId, await of('junk'), incoming);
    case 'unjunk':
      return remove(trx, await of('junk'), incoming);
    case 'notJunk': {
      const changed = await remove(trx, await of('junk'), incoming);
      return [...changed, ...(await add(trx, ownerId, await of('inbox'), changed))];
    }
    case 'inbox': {
      // Out of the bin too; junk is left as junk, which only `notJunk` undoes.
      const restored = await remove(trx, await of('trash'), all);
      const junk = await trx
        .selectFrom('message_labels')
        .select('message_id')
        .where('label_id', '=', await of('junk'))
        .where('message_id', 'in', incoming.length > 0 ? incoming : [null])
        .execute();
      const kept = new Set(junk.map((row) => row.message_id));
      const back = incoming.filter((id) => !kept.has(id));
      return [...restored, ...(await add(trx, ownerId, await of('inbox'), back))];
    }
    case 'label':
      return add(trx, ownerId, request.labelId as string, all);
    case 'unlabel':
      return remove(trx, request.labelId as string, all);
    case 'purge':
      return purge(trx, ownerId, chosen, cancelled);
  }
}

/**
 * A conversation of Talk stays listed for what he wrote in it until it is archived, however
 * its mail was put away; moving it back undoes that. Gives a mail of his own in each one it
 * changed, to be told of: moving that back changes nothing else.
 */
async function archiveChats(
  trx: Db,
  ownerId: string,
  { action, upTo }: ActionRequest,
  chosen: Chosen[],
): Promise<string[]> {
  if (action !== 'archive' && action !== 'inbox') return [];
  const ids = chosen.map((m) => m.id);
  const touched = sql`
    select c.id, c.key, max(m.id::text) filter (where m.direction = 'out') as message_id
      from messages m join chats c on c.id = m.chat_id
      where m.id = any(${ids}::uuid[])
      group by c.id, c.key`;
  const inbox = await systemLabel(trx, ownerId, { system: 'inbox' });
  const { rows } =
    action === 'archive'
      ? await sql<{ message_id: string | null }>`
          with t as (${touched}), kept as (
            insert into chat_prefs (owner_id, key, archived_up_to)
              select ${ownerId}, t.key, ${upTo}::bigint from t
                -- Not while something of it that he has seen is still in the inbox.
                where not exists (select 1 from messages o
                  join message_labels l on l.message_id = o.id and l.label_id = ${inbox}
                  where o.chat_id = t.id and o.created_seq <= ${upTo})
            on conflict (owner_id, key) do update set archived_up_to = excluded.archived_up_to
              where chat_prefs.archived_up_to is distinct from excluded.archived_up_to
            returning key
          )
          select t.message_id from t join kept using (key)
        `.execute(trx)
      : await sql<{ message_id: string | null }>`
          with t as (${touched}), back as (
            update chat_prefs p set archived_up_to = null from t
              where p.owner_id = ${ownerId} and p.key = t.key and p.archived_up_to is not null
            returning p.key
          )
          select t.message_id from t join back using (key)
        `.execute(trx);
  return rows.flatMap((row) => (row.message_id ? [row.message_id] : []));
}

/**
 * Null when the label named is not one of the owner's own. `cancelled` are sends that were
 * waiting on mail now deleted for good.
 */
export function act(db: Db, ownerId: string, request: ActionRequest) {
  return db.transaction().execute(async (trx) => {
    await lockOwner(trx, ownerId);
    if (request.labelId !== undefined) {
      const own = await trx
        .selectFrom('labels')
        .select('id')
        .where('id', '=', request.labelId)
        .where('owner_id', '=', ownerId)
        .where('system', 'is', null)
        .executeTakeFirst();
      if (!own) return null;
    }
    const chosen = await choose(trx, ownerId, request);
    const cancelled: string[] = [];
    let changed: string[] = [];
    if (chosen.length > 0) {
      const incoming = chosen.filter((m) => m.direction === 'in').map((m) => m.id);
      const spam = request.action === 'junk' || request.action === 'notJunk';
      // Before the move: an undo must not move what the action before it had left in place.
      const undone =
        request.undo && (spam || request.action === 'unjunk')
          ? await unteach(trx, ownerId, incoming, request.action === 'junk' ? 'good' : 'spam')
          : null;
      const moving =
        undone && request.action === 'junk'
          ? chosen.filter((m) => !undone.stayed.has(m.id))
          : chosen;
      const applied = await apply(trx, ownerId, request, moving, cancelled);
      const remarked = undone
        ? undone.marked
        : spam
          ? await teach(
              trx,
              ownerId,
              incoming,
              request.action === 'junk' ? 'spam' : 'good',
              new Set(applied),
            )
          : [];
      const archived = await archiveChats(trx, ownerId, request, chosen);
      changed = [...new Set([...applied, ...remarked, ...archived])];
    }
    for (const id of changed) await change(trx, ownerId, id);
    return { changed, seq: await latestSeq(trx, ownerId), cancelled };
  });
}
