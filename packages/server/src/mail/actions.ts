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
import { folders } from './queries.ts';

type Chosen = { id: string; direction: string; blob: string; away: boolean };
type System = 'inbox' | 'junk' | 'trash';

async function choose(
  trx: Db,
  ownerId: string,
  { target, upTo }: ActionRequest,
): Promise<Chosen[]> {
  const where =
    'messageIds' in target
      ? sql<boolean>`m.id = any(${target.messageIds}::uuid[])`
      : 'threadId' in target
        ? sql<boolean>`m.thread_id = ${target.threadId}`
        : (await folders(trx, ownerId)).shows.updates;
  const { rows } = await sql<Chosen>`
    select m.id, m.direction, m.blob, exists (
        select 1 from message_labels ml join labels l on l.id = ml.label_id
          where ml.message_id = m.id and l.system in ('trash', 'junk')
      ) as away
    from messages m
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
async function purge(trx: Db, ownerId: string, chosen: Chosen[]): Promise<string[]> {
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
  await removeMail(trx, ownerId, ids);
  await sql`
    update blobs b set unused_since = now()
      where b.sha256 = any(${rows.map((row) => row.blob)}::text[])
        and not exists (select 1 from messages m where m.blob = b.sha256)
  `.execute(trx);
  return ids;
}

/** The latest mail of a conversation: of those not in the bin or junk, while there is one. */
function latest(chosen: Chosen[], direction?: 'in'): string[] {
  const mails = direction ? chosen.filter((m) => m.direction === direction) : chosen;
  const here = mails.filter((m) => !m.away);
  return (here.length > 0 ? here : mails).slice(-1).map((m) => m.id);
}

async function apply(trx: Db, ownerId: string, request: ActionRequest, chosen: Chosen[]) {
  const all = chosen.map((m) => m.id);
  const incoming = chosen.filter((m) => m.direction === 'in').map((m) => m.id);
  const of = (system: System) => systemLabel(trx, ownerId, { system });
  const inThread = 'threadId' in request.target;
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
    case 'junk': {
      const changed = await add(trx, ownerId, await of('junk'), incoming);
      return [...changed, ...(await remove(trx, await of('inbox'), incoming))];
    }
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
      return purge(trx, ownerId, chosen);
  }
}

/** Null when the label named is not one of the owner's own. */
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
    const changed =
      chosen.length > 0 ? [...new Set(await apply(trx, ownerId, request, chosen))] : [];
    for (const id of changed) await change(trx, ownerId, id);
    return { changed, seq: await latestSeq(trx, ownerId) };
  });
}
