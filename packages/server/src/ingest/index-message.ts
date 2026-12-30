/**
 * Does what a delivery intends, in one transaction for each: makes its message, or adds to
 * the one it is a copy of. Whatever goes wrong, the message is listed and its bytes are
 * there, and what is derived from them is tried until it is done.
 */
import { randomUUID } from 'node:crypto';
import { addressKey, parseAddress, untagged } from '@jodmai/core/address';
import type { HeaderField } from '@jodmai/core/spam';
import type { ParsedMail } from '@jodmai/core/types';
import { sql } from 'kysely';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';
import type { MailReader } from '../mail/reader.ts';
import { judgeArrival } from '../mail/spam.ts';
import { queueNotification } from '../push/queue.ts';
import { placeForged } from './chats.ts';
import {
  arrivalOf,
  change,
  type Delivery,
  fault,
  lockOwner,
  others,
  ownerAddresses,
  type Prepared,
  read,
  rebuild,
  stateOf,
  writeParts,
} from './derived.ts';
import { prepare } from './prepare.ts';
import { ensurePeople, labelId } from './records.ts';
import { searchDoc } from './search-doc.ts';
import type { Folder } from './sources.ts';
import { kept } from './state.ts';
import { newThread, placeMail } from './thread.ts';

export type IndexDeps = {
  db: Db;
  blobs: BlobStore;
  reader: MailReader;
  log: Log;
  /** The receiving server whose `Authentication-Results` count. */
  trustedAuthServId?: string;
  /** What that server's own headers say of a mail, for the spam filter; null when unsure. */
  receivingChecks?: (fields: HeaderField[]) => { score: number | null } | null;
  clock?: () => Date;
};

/** Asks the spam filter about a mail that has just arrived; `file` moves it to Spam. */
type Judge = (
  trx: Db,
  ownerId: string,
  messageId: string,
  file: () => Promise<unknown>,
) => Promise<void>;

/** Mail delivered to an address that is not on the list is the owner's too: a catch-all. */
async function noteDeliveredTo(trx: Db, ownerId: string, envelopeTo: string): Promise<void> {
  const parsed = parseAddress(envelopeTo);
  // Longer than an address can be: no address to add.
  if (!parsed || parsed.address.length > 320) return;
  if ((await ownerAddresses(trx, ownerId))(parsed.address)) return;
  await trx
    .insertInto('addresses')
    .values({
      address: untagged(addressKey(parsed.address)),
      owner_id: ownerId,
      kind: 'alias',
      can_send: true,
    })
    .onConflict((conflict) => conflict.column('address').doNothing())
    .execute();
}

/** Mail of somebody he blocked is kept like any, in junk. */
async function junkIfBlocked(trx: Db, ownerId: string, messageId: string): Promise<void> {
  if (await fromBlocked(trx, ownerId, messageId)) {
    await addLabel(trx, ownerId, messageId, { system: 'junk' }, true);
  }
}

async function fromBlocked(trx: Db, ownerId: string, messageId: string): Promise<boolean> {
  const found = await trx
    .selectFrom('messages as m')
    .innerJoin('person_addresses as a', (join) =>
      join.onRef('a.owner_id', '=', 'm.owner_id').onRef('a.address_key', '=', 'm.from_key'),
    )
    .innerJoin('people as p', 'p.id', 'a.person_id')
    .select('p.id')
    .where('m.owner_id', '=', ownerId)
    .where('m.id', '=', messageId)
    .where('m.direction', '=', 'in')
    .where('p.blocked', '=', true)
    .executeTakeFirst();
  return found !== undefined;
}

/** Returns whether the message did not carry the label before. */
async function addLabel(
  trx: Db,
  ownerId: string,
  messageId: string,
  label: Folder,
  byBlock = false,
) {
  const added = await trx
    .insertInto('message_labels')
    .values({
      message_id: messageId,
      label_id: await labelId(trx, ownerId, label),
      owner_id: ownerId,
      by_block: byBlock,
    })
    .onConflict((conflict) => conflict.columns(['message_id', 'label_id']).doNothing())
    .returning('message_id')
    .executeTakeFirst();
  return added !== undefined;
}

const INBOX: Folder = { system: 'inbox' };
const isAway = (label: Folder) =>
  'system' in label && (label.system === 'junk' || label.system === 'trash');

/** Where a message is, as the owner can move it: its system labels. */
async function placeOf(trx: Db, messageId: string): Promise<string> {
  const { rows } = await sql<{ place: string }>`
    select coalesce(string_agg(l.system, ',' order by l.system), '') as place
      from message_labels ml join labels l on l.id = ml.label_id
      where ml.message_id = ${messageId} and l.system is not null
  `.execute(trx);
  return rows[0]?.place ?? '';
}

const leaveAs = async (trx: Db, deliveryId: string, messageId: string) =>
  trx
    .updateTable('deliveries')
    .set({ left_as: await placeOf(trx, messageId) })
    .where('id', '=', deliveryId)
    .execute();

/** The label this delivery's message is to carry. */
function intended({ label_system, label_name }: Delivery): Folder | null {
  if (label_system) return { system: label_system };
  return label_name === null ? null : { name: label_name };
}

/** Every label of a message made from this delivery. */
function filedUnder(delivery: Delivery): Folder[] {
  const state = kept(delivery.restored);
  if (!state) {
    const one = intended(delivery);
    return one ? [one] : [];
  }
  const places = [
    state.inbox && ('inbox' as const),
    state.spam && ('junk' as const),
    state.bin && ('trash' as const),
  ].filter((system) => system !== false);
  return [...places.map((system) => ({ system })), ...state.labels.map((name) => ({ name }))];
}

/** The delivery that was first with a message: it says whose the message is. */
const claimOf = (trx: Db, delivery: Delivery) =>
  trx
    .selectFrom('deliveries')
    .selectAll()
    .where('owner_id', '=', delivery.owner_id)
    .where('mail_key', '=', delivery.mail_key)
    .where('claims', '=', true)
    .executeTakeFirst();

/** A message already here that this delivery is a copy of. */
async function copyOf(trx: Db, ownerId: string, message: Prepared['message']) {
  const stored = () =>
    trx
      .selectFrom('messages')
      .select(['id', 'direction', 'imported'])
      .where('owner_id', '=', ownerId);
  const same = await stored().where('fingerprint', '=', message.fingerprint).executeTakeFirst();
  if (same) return same;
  // The owner's own mail coming back: a copy to himself, or a list's echo. The id alone
  // proves nothing, since every recipient knows it.
  const { message_id: id } = message;
  if (message.imported || !message.mine || message.dmarc !== 'pass' || !id) return undefined;
  return stored()
    .where('direction', '=', 'out')
    .where((eb) => eb.or([eb('wire_id', '=', id), eb('message_id', '=', id)]))
    .executeTakeFirst();
}

/** Whether the delivery is of the import that made the message, and that one is not done. */
async function ownImport(trx: Db, delivery: Delivery, claim: Delivery): Promise<boolean> {
  if (claim.import_id !== delivery.import_id || claim.left_as === null) return false;
  const open = await trx
    .selectFrom('imports')
    .select('id')
    .where('id', '=', delivery.import_id as string)
    .where('finished_at', 'is', null)
    .executeTakeFirst();
  return open !== undefined;
}

/**
 * Adds to a message what another delivery of it brings. An import only ever adds, and only
 * to a message it made itself: what else it owes it, the owner's marks notwithstanding.
 */
async function attach(
  trx: Db,
  ownerId: string,
  delivery: Delivery,
  { message, participants }: Prepared,
  existing: { id: string; direction: 'in' | 'out'; imported: boolean },
  mine: (address: string) => boolean,
): Promise<void> {
  const claim = await claimOf(trx, delivery);
  // The owner has not moved it since it was last put somewhere.
  const unmoved = claim !== undefined && claim.left_as === (await placeOf(trx, existing.id));
  let changed = false;
  if (delivery.folder !== null) {
    if (!claim || !(await ownImport(trx, delivery, claim))) return;
    const label = intended(delivery);
    // Its folder's name is owed. A place only where the owner has not moved it, and never
    // the bin or spam: an old copy there says nothing about a message kept elsewhere.
    if (label && ('name' in label || (unmoved && !isAway(label)))) {
      changed = await addLabel(trx, ownerId, existing.id, label);
    }
    // Found in a Sent folder: now known to be the owner's own.
    if (message.direction === 'out' && existing.direction === 'in') {
      await trx
        .updateTable('messages')
        .set({ direction: 'out' })
        .where('id', '=', existing.id)
        .execute();
      const written = others(participants, mine, ['to', 'cc', 'bcc']);
      await ensurePeople(trx, ownerId, written, true);
      await placeForged(trx, ownerId, written);
      await placeMail(trx, ownerId, existing.id);
      changed = true;
    }
  } else if (
    message.verified &&
    (existing.imported || (existing.direction === 'out' && message.mine))
  ) {
    // It has now arrived here as well: into the inbox, unread.
    await addLabel(trx, ownerId, existing.id, INBOX);
    await trx.updateTable('messages').set({ seen: false }).where('id', '=', existing.id).execute();
    changed = true;
  }
  if (!changed) return;
  await change(trx, ownerId, existing.id);
  if (claim && unmoved) await leaveAs(trx, claim.id, existing.id);
}

async function insert(
  trx: Db,
  ownerId: string,
  delivery: Delivery,
  prepared: Prepared,
  mine: (address: string) => boolean,
  reason: string | null,
  judge: Judge | null,
): Promise<string> {
  const id = randomUUID();
  const state = kept(delivery.restored);
  const { seq } = await change(trx, ownerId, id);
  const thread = await newThread(trx, ownerId, {
    topic: prepared.message.topic,
    receivedAt: prepared.message.received_at,
  });
  await trx
    .insertInto('messages')
    .values({
      ...prepared.message,
      id,
      owner_id: ownerId,
      thread_id: thread,
      seen: delivery.seen,
      starred: state?.starred ?? false,
      leaving: state?.leaving ?? null,
      derived_error: reason,
      failing_since: reason === null ? null : sql`now()`,
      created_seq: seq,
    })
    .execute();
  // What it asked a list for does not make the list somebody he knows.
  await writeParts(trx, ownerId, id, prepared, mine, undefined, false, state?.leaving ?? null);
  for (const label of filedUnder(delivery)) await addLabel(trx, ownerId, id, label);
  await junkIfBlocked(trx, ownerId, id);
  await placeMail(trx, ownerId, id);
  if (delivery.import_id) await leaveAs(trx, delivery.id, id);
  // Only mail that arrives is judged, after it has its thread: never one brought in.
  const { direction, derived } = prepared.message;
  if (judge && delivery.folder === null && direction === 'in' && derived === 'done') {
    await judge(trx, ownerId, id, () => addLabel(trx, ownerId, id, { system: 'junk' }));
  }
  return id;
}

/**
 * Does what one delivery intends: makes its message, or adds to the one that is there.
 * The first delivery of a message says what it is made like, whichever is indexed first.
 */
async function store(
  trx: Db,
  delivery: Delivery,
  mail: ParsedMail,
  reason: string | null,
  judge: Judge | null,
): Promise<string | null> {
  const ownerId = delivery.owner_id;
  if (delivery.envelope_to) await noteDeliveredTo(trx, ownerId, delivery.envelope_to);
  const mine = await ownerAddresses(trx, ownerId);
  const prepared = await prepare(mail, arrivalOf(delivery, reason !== null), mine);
  const existing = await copyOf(trx, ownerId, prepared.message);
  if (existing) {
    await attach(trx, ownerId, delivery, prepared, existing, mine);
    return existing.id;
  }
  const claim = delivery.claims ? delivery : await claimOf(trx, delivery);
  if (claim && claim.id !== delivery.id) {
    // Not applied yet: it goes first, and this one is then added to what it made.
    if (claim.state !== 'indexed') {
      const made = await apply(trx, claim, mail, reason, judge);
      // It was read from this copy's bytes: its own are read before it counts as done.
      if (made && claim.blob !== delivery.blob) {
        await trx
          .updateTable('messages')
          .set({ derived: 'waiting' })
          .where('id', '=', made)
          .where('derived', '=', 'done')
          .execute();
      }
      await store(trx, delivery, mail, reason, judge);
      return made;
    }
    // Its message was made and is gone: the owner removed it, and a copy from an import
    // does not bring it back. Mail that arrives is never dropped.
    if (delivery.folder !== null) return null;
  }
  return insert(trx, ownerId, delivery, prepared, mine, reason, judge);
}

/** Applies a delivery that the caller holds, and marks it applied. */
async function apply(
  trx: Db,
  delivery: Delivery,
  mail: ParsedMail,
  reason: string | null,
  judge: Judge | null,
) {
  const messageId = await store(trx, delivery, mail, reason, judge);
  await setState(trx, delivery.id, 'indexed', null, messageId);
  return messageId;
}

export type Indexed = {
  messageId: string | null;
  /** Applying it failed; the message is listed, and it is tried again. */
  attention: boolean;
  /** What is derived from the message is not done: its words could not be read. */
  unreadable: boolean;
};

/** Nothing to do: it is applied, or gone. */
const done = (messageId: string | null): Indexed => ({
  messageId,
  attention: false,
  unreadable: false,
});

/** The delivery, held together with all of its owner's mail: one message at a time. */
async function held(trx: Db, deliveryId: string): Promise<Delivery | undefined> {
  const row = await trx
    .selectFrom('deliveries')
    .select('owner_id')
    .where('id', '=', deliveryId)
    .executeTakeFirst();
  if (!row) return undefined;
  // No copy is then made twice, and none misses one indexed with it.
  await lockOwner(trx, row.owner_id);
  return trx
    .selectFrom('deliveries')
    .selectAll()
    .where('id', '=', deliveryId)
    .forUpdate()
    .executeTakeFirst();
}

const said = (value: string | null | undefined, max: number) =>
  value?.replaceAll('\0', '').slice(0, max).toWellFormed() || null;

/**
 * The message of a delivery that could not be applied: what its headers say, where it is to
 * go, and its bytes. It is that message, not one beside it: copies attach to it, and
 * rebuild() fills it.
 */
async function listBare(
  trx: Db,
  delivery: Delivery,
  reason: string,
  mail: ParsedMail | null,
): Promise<string> {
  const ownerId = delivery.owner_id;
  const id = randomUUID();
  const state = kept(delivery.restored);
  const { seq } = await change(trx, ownerId, id);
  const thread = await newThread(trx, ownerId, { topic: '', receivedAt: delivery.received_at });
  await trx
    .insertInto('messages')
    .values({
      id,
      owner_id: ownerId,
      thread_id: thread,
      blob: delivery.blob,
      direction: delivery.from_sent ? 'out' : 'in',
      fingerprint: delivery.mail_key,
      from_addr: said(mail?.from?.address ?? delivery.envelope_from, 320),
      from_name: said(mail?.from?.name, 200),
      subject: said(mail?.subject, 2000) ?? '',
      topic: '',
      received_at: delivery.received_at,
      body_text: '',
      preview: '',
      has_html: false,
      has_layout: false,
      list_unsubscribe: false,
      spf: delivery.spf,
      dkim: delivery.dkim,
      dmarc: delivery.dmarc,
      verified: state?.verified ?? false,
      suspect: state?.suspicious ?? false,
      imported: state?.imported ?? delivery.folder !== null,
      seen: delivery.seen,
      starred: state?.starred ?? false,
      leaving: state?.leaving ?? null,
      unreadable: true,
      derived: 'attention',
      derived_error: reason,
      failing_since: sql`now()`,
      index_version: 0,
      created_seq: seq,
      search: sql`lower(${searchDoc({
        subject: said(mail?.subject, 2000) ?? '',
        from_name: said(mail?.from?.name, 200),
        from_addr: said(mail?.from?.address ?? delivery.envelope_from, 320),
        body_text: '',
      })})`,
    })
    .execute();
  for (const label of filedUnder(delivery)) await addLabel(trx, ownerId, id, label);
  await junkIfBlocked(trx, ownerId, id);
  if (delivery.import_id) await leaveAs(trx, delivery.id, id);
  return id;
}

const setState = (
  trx: Db,
  deliveryId: string,
  state: 'indexed' | 'attention',
  reason: string | null,
  messageId: string | null,
) =>
  trx
    .updateTable('deliveries')
    .set({
      state,
      error: reason,
      message_ref: messageId,
      failing_since: state === 'indexed' ? null : sql`coalesce(failing_since, now())`,
    })
    .where('id', '=', deliveryId)
    .execute();

/** Applying failed: the message is listed all the same, and the delivery tried again. */
async function setAside(
  { db, clock, log }: IndexDeps,
  deliveryId: string,
  reason: string,
  mail: ParsedMail | null,
): Promise<Indexed> {
  /** The mail that arrived and was listed just now. */
  let arrived: { id: string; at: Date } | null = null;
  const list = (headers: ParsedMail | null) =>
    db.transaction().execute(async (trx) => {
      arrived = null;
      const delivery = await held(trx, deliveryId);
      if (!delivery || delivery.state === 'indexed') return done(delivery?.message_ref ?? null);
      const existing = await trx
        .selectFrom('messages')
        .select('id')
        .where('owner_id', '=', delivery.owner_id)
        .where('fingerprint', '=', delivery.mail_key)
        .executeTakeFirst();
      let messageId = existing?.id ?? null;
      if (messageId === null) {
        // The first delivery of a message says what it is made like.
        const claim = delivery.claims ? delivery : await claimOf(trx, delivery);
        if (claim && claim.state !== 'indexed') {
          messageId = await listBare(trx, claim, reason, headers);
          await setState(trx, claim.id, 'attention', reason, messageId);
          if (claim.folder === null) arrived = { id: messageId, at: claim.received_at };
        }
      }
      await setState(trx, deliveryId, 'attention', reason, messageId);
      return { messageId, attention: true, unreadable: false };
    });
  // Should what the headers say be what cannot be stored, it is listed without them.
  const listed = mail ? await list(mail).catch(() => list(null)) : await list(null);
  // It is told of all the same. On its own: a mail is listed even where telling of it fails.
  const bare = arrived as { id: string; at: Date } | null;
  if (bare) {
    await db
      .transaction()
      .execute((trx) => queueNotification(trx, bare.id, bare.at, clock?.() ?? new Date()))
      .catch((error) => log.error(`telling of ${bare.id} failed: ${fault(error)}`));
  }
  return listed;
}

/** What came of it: what is not done yet is tried now, where this call is a reason to. */
async function outcome(
  deps: IndexDeps,
  messageId: string | null,
  again: boolean,
): Promise<Indexed> {
  if (messageId === null) return done(null);
  try {
    let state = await stateOf(deps.db, messageId);
    if (again && state !== null && state !== 'done') state = await rebuild(deps, messageId);
    return { messageId, attention: false, unreadable: state !== null && state !== 'done' };
  } catch (error) {
    deps.log.error(`rebuilding message ${messageId} failed: ${fault(error)}`);
    return { messageId, attention: false, unreadable: true };
  }
}

/**
 * Indexes a delivery that waits, or tries again one that needs attention, or what is not
 * done of its message. It fails only when the database cannot even list the message; the
 * delivery then stays as it was.
 */
export async function indexDelivery(deps: IndexDeps, deliveryId: string): Promise<Indexed> {
  let headers: ParsedMail | null = null;
  let messageId: string | null;
  let again = true;
  try {
    const delivery = await deps.db
      .selectFrom('deliveries')
      .selectAll()
      .where('id', '=', deliveryId)
      .executeTakeFirst();
    if (!delivery) return done(null);
    if (delivery.state === 'indexed') messageId = delivery.message_ref;
    else {
      // Read before the transaction: it may take seconds.
      const raw = await deps.blobs.get(delivery.blob);
      const { mail, reason } = await read(deps, raw);
      const judge: Judge = (trx, ownerId, messageId, file) => {
        const arrived = { mail, raw, receivingChecks: deps.receivingChecks };
        return judgeArrival(trx, ownerId, messageId, arrived, file, deps.log);
      };
      headers = mail;
      // Not again in the same breath; but a copy read whole may finish what another could not.
      again = reason === null;
      messageId = await deps.db.transaction().execute(async (trx) => {
        const current = await held(trx, deliveryId);
        if (!current || current.state === 'indexed') return current?.message_ref ?? null;
        const made = await apply(trx, current, mail, reason, judge);
        // In the same transaction: a mail that arrived is never left untold.
        if (made && current.folder === null) {
          await queueNotification(trx, made, current.received_at, deps.clock?.() ?? new Date());
        }
        return made;
      });
    }
  } catch (error) {
    deps.log.error(`indexing delivery ${deliveryId} failed: ${fault(error)}`);
    return setAside(deps, deliveryId, fault(error), headers);
  }
  return outcome(deps, messageId, again);
}
