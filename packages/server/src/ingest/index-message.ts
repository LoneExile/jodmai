/**
 * Turns a delivery into what the app shows: one transaction for each message. Whatever
 * goes wrong, the message is listed and its bytes are there.
 */
import { randomUUID } from 'node:crypto';
import { addressKey, parseAddress, untagged } from '@jodmai/core/address';
import { UnreadableMail } from '@jodmai/core/mime';
import type { ParsedMail } from '@jodmai/core/types';
import { type Selectable, sql } from 'kysely';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import type { DB } from '../db/schema.ts';
import type { Log } from '../log.ts';
import type { MailReader } from '../mail/reader.ts';
import { INDEX_VERSION, prepare } from './prepare.ts';
import { ensurePeople, labelId } from './records.ts';
import type { Folder } from './sources.ts';
import { newThread, placeMail } from './thread.ts';

export type IndexDeps = {
  db: Db;
  blobs: BlobStore;
  reader: MailReader;
  log: Log;
  /** The receiving server whose `Authentication-Results` count. */
  trustedAuthServId?: string;
};

type Delivery = Selectable<DB['deliveries']>;
type Prepared = Awaited<ReturnType<typeof prepare>>;

/** What is shown of a message whose bytes say nothing that can be read. */
const NOTHING: ParsedMail = {
  messageId: null,
  inReplyTo: [],
  references: [],
  from: null,
  replyTo: [],
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  date: null,
  dateText: null,
  text: '',
  html: null,
  parts: [],
  listId: null,
  listPost: null,
  listUnsubscribe: false,
  precedence: null,
  autoSubmitted: null,
  authResults: { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' },
};

/** The kind of a fault: its words may quote a message. */
export const fault = (error: unknown) => (error as { code?: string }).code ?? (error as Error).name;

/** What the message says, or as much of it as can be read and the reason it is not all. */
async function read({ reader, log, trustedAuthServId }: IndexDeps, raw: Uint8Array) {
  try {
    return { mail: await reader.parse(raw, trustedAuthServId), reason: null };
  } catch (error) {
    const expected = error instanceof UnreadableMail;
    if (!expected) log.error(`reading a message failed: ${fault(error)}`);
    const headers = await reader.headers(raw, trustedAuthServId).catch(() => NOTHING);
    const mail: ParsedMail = { ...headers, text: '', html: null, parts: [] };
    return { mail, reason: expected ? error.message : 'the message could not be read' };
  }
}

/** The owner's addresses, as a test of one address; with or without a plus tag. */
export async function ownerAddresses(db: Db, ownerId: string) {
  const rows = await db
    .selectFrom('addresses')
    .select('address')
    .where('owner_id', '=', ownerId)
    .execute();
  const owned = new Set(rows.map((row) => row.address));
  return (address: string) => {
    const key = addressKey(address);
    return owned.has(key) || owned.has(untagged(key));
  };
}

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

const change = (trx: Db, ownerId: string, messageId: string) =>
  trx
    .insertInto('changes')
    .values({ owner_id: ownerId, kind: 'message', ref: messageId })
    .returning('seq')
    .executeTakeFirstOrThrow();

/** Returns whether the message did not carry the label before. */
async function addLabel(trx: Db, ownerId: string, messageId: string, label: Folder) {
  const added = await trx
    .insertInto('message_labels')
    .values({
      message_id: messageId,
      label_id: await labelId(trx, ownerId, label),
      owner_id: ownerId,
    })
    .onConflict((conflict) => conflict.columns(['message_id', 'label_id']).doNothing())
    .returning('message_id')
    .executeTakeFirst();
  return added !== undefined;
}

const INBOX: Folder = { system: 'inbox' };
const isAway = (label: Folder) =>
  'system' in label && (label.system === 'junk' || label.system === 'trash');

/** All of a message that the owner can change: where it is, what it carries, how marked. */
async function markOf(trx: Db, messageId: string): Promise<string> {
  const { rows } = await sql<{ mark: string }>`
    select concat_ws(' ', m.direction, m.seen, m.starred,
        (select string_agg(label_id::text, ',' order by label_id)
          from message_labels where message_id = m.id)) as mark
      from messages m where m.id = ${messageId}
  `.execute(trx);
  return rows[0]?.mark ?? '';
}

const leaveAs = async (trx: Db, deliveryId: string, messageId: string) =>
  trx
    .updateTable('deliveries')
    .set({ left_as: await markOf(trx, messageId) })
    .where('id', '=', deliveryId)
    .execute();

/** The label this delivery's message is to carry. */
function intended({ label_system, label_name }: Delivery): Folder | null {
  if (label_system) return { system: label_system };
  return label_name === null ? null : { name: label_name };
}

/** Read from the delivery alone, so that it does not matter who indexes it, or when. */
const arrivalOf = (delivery: Delivery, unreadable: boolean) => ({
  key: delivery.mail_key,
  blob: delivery.blob,
  receivedAt: delivery.received_at,
  auth: { spf: delivery.spf, dkim: delivery.dkim, dmarc: delivery.dmarc },
  imported: delivery.folder !== null,
  fromSent: delivery.from_sent,
  junk: delivery.label_system === 'junk',
  unreadable,
});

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

/**
 * An import only ever adds. To a message the same, unfinished import made, and the owner
 * has left as it was, it may add what it still owes; anything else stays as it is.
 *
 * @returns the delivery that claims the message, if this one may add to it
 */
async function owing(trx: Db, delivery: Delivery, messageId: string): Promise<string | undefined> {
  const claim = await claimOf(trx, delivery);
  if (!claim || claim.import_id !== delivery.import_id || claim.left_as === null) return undefined;
  const open = await trx
    .selectFrom('imports')
    .select('id')
    .where('id', '=', delivery.import_id as string)
    .where('finished_at', 'is', null)
    .executeTakeFirst();
  return open && claim.left_as === (await markOf(trx, messageId)) ? claim.id : undefined;
}

async function attach(
  trx: Db,
  ownerId: string,
  delivery: Delivery,
  { message, participants }: Prepared,
  existing: { id: string; direction: 'in' | 'out'; imported: boolean },
  mine: (address: string) => boolean,
): Promise<void> {
  let claim: string | undefined;
  let changed = false;
  if (delivery.folder !== null) {
    claim = await owing(trx, delivery, existing.id);
    if (!claim) return;
    const label = intended(delivery);
    // An old copy in Bin or Spam says nothing about a message kept elsewhere.
    if (label && !isAway(label)) changed = await addLabel(trx, ownerId, existing.id, label);
    // Found in a Sent folder: now known to be the owner's own.
    if (message.direction === 'out' && existing.direction === 'in') {
      await trx
        .updateTable('messages')
        .set({ direction: 'out' })
        .where('id', '=', existing.id)
        .execute();
      await ensurePeople(trx, ownerId, others(participants, mine, ['to', 'cc', 'bcc']), true);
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
  if (claim) await leaveAs(trx, claim, existing.id);
}

const others = (
  participants: Prepared['participants'],
  mine: (address: string) => boolean,
  roles: string[],
) =>
  participants
    .filter((p) => roles.includes(p.role) && !mine(p.address))
    .map((p) => ({ address: p.address, ...(p.name && { name: p.name }) }));

async function insert(
  trx: Db,
  ownerId: string,
  delivery: Delivery,
  { message, participants, attachments }: Prepared,
  mine: (address: string) => boolean,
): Promise<string> {
  await ensurePeople(trx, ownerId, others(participants, mine, ['from', 'to', 'cc', 'bcc']), false);
  // Who the owner wrote to is someone he knows.
  if (message.direction === 'out') {
    await ensurePeople(trx, ownerId, others(participants, mine, ['to', 'cc', 'bcc']), true);
  }
  const id = randomUUID();
  const { seq } = await change(trx, ownerId, id);
  const thread = await newThread(trx, ownerId, {
    topic: message.topic,
    receivedAt: message.received_at,
  });
  await trx
    .insertInto('messages')
    .values({
      ...message,
      id,
      owner_id: ownerId,
      thread_id: thread,
      seen: delivery.seen,
      created_seq: seq,
    })
    .execute();
  if (participants.length > 0) {
    await trx
      .insertInto('message_participants')
      .values(participants.map((p) => ({ ...p, message_id: id, owner_id: ownerId })))
      .execute();
  }
  if (attachments.length > 0) {
    await trx
      .insertInto('attachments')
      .values(attachments.map((a) => ({ ...a, message_id: id, owner_id: ownerId })))
      .execute();
  }
  const label = intended(delivery);
  if (label) await addLabel(trx, ownerId, id, label);
  await placeMail(trx, ownerId, id);
  if (delivery.import_id) await leaveAs(trx, delivery.id, id);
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
): Promise<{ messageId: string | null; created: boolean }> {
  const ownerId = delivery.owner_id;
  if (delivery.envelope_to) await noteDeliveredTo(trx, ownerId, delivery.envelope_to);
  const mine = await ownerAddresses(trx, ownerId);
  const prepared = await prepare(mail, arrivalOf(delivery, reason !== null), mine);
  const existing = await copyOf(trx, ownerId, prepared.message);
  if (existing) {
    await attach(trx, ownerId, delivery, prepared, existing, mine);
    return { messageId: existing.id, created: false };
  }
  const claim = delivery.claims ? delivery : await claimOf(trx, delivery);
  if (claim && claim.id !== delivery.id) {
    // Not applied yet: it goes first, and this one is then added to what it made.
    if (claim.state !== 'indexed') {
      await apply(trx, claim, mail, reason);
      return { ...(await store(trx, delivery, mail, reason)), created: true };
    }
    // Its message was made and is gone: the owner removed it, and a copy from an import
    // does not bring it back. Mail that arrives is never dropped.
    if (delivery.folder !== null) return { messageId: null, created: false };
  }
  return { messageId: await insert(trx, ownerId, delivery, prepared, mine), created: true };
}

/**
 * Applies a delivery that the caller holds, and marks it applied, or in need of attention
 * when its words could not be read.
 */
async function apply(trx: Db, delivery: Delivery, mail: ParsedMail, reason: string | null) {
  const before = delivery.state === 'attention' ? await withdraw(trx, delivery) : undefined;
  const made = await store(trx, delivery, mail, reason);
  // What the owner did to the stand-in goes on to the message, not to another's copy.
  if (before && made.created) {
    const { seen, starred } = before;
    await trx
      .updateTable('messages')
      .set({ seen, starred })
      .where('id', '=', made.messageId)
      .execute();
  }
  await setState(trx, delivery.id, reason, made.messageId);
  return made.messageId;
}

export type Indexed = {
  messageId: string | null;
  /** Listed, but something went wrong taking it in; it is tried again. */
  attention: boolean;
  /** Its words could not be read. */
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
  // No thread, person or copy is then made twice, and no mail misses one indexed with it.
  await sql`select pg_advisory_xact_lock(hashtext(${`index:${row.owner_id}`}))`.execute(trx);
  return trx
    .selectFrom('deliveries')
    .selectAll()
    .where('id', '=', deliveryId)
    .forUpdate()
    .executeTakeFirst();
}

/** Takes away the stand-in of an earlier try, and returns what the owner did to it. */
async function withdraw(trx: Db, delivery: Delivery) {
  const { message_ref: ref, owner_id: ownerId } = delivery;
  if (ref === null) return undefined;
  const standing = await trx
    .selectFrom('messages')
    .select(['id', 'thread_id', 'seen', 'starred'])
    .where('id', '=', ref)
    .where('attention', '=', true)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('deliveries')
            .select('id')
            .where('message_ref', '=', ref)
            .where('id', '!=', delivery.id),
        ),
      ),
    )
    .executeTakeFirst();
  if (!standing) return undefined;
  await trx.deleteFrom('messages').where('id', '=', standing.id).execute();
  await trx
    .deleteFrom('threads')
    .where('id', '=', standing.thread_id)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb.selectFrom('messages').select('id').where('thread_id', '=', standing.thread_id),
        ),
      ),
    )
    .execute();
  await change(trx, ownerId, standing.id);
  return standing;
}

const said = (value: string | null | undefined, max: number) =>
  value?.replaceAll('\0', '').slice(0, max).toWellFormed() || null;

/**
 * A message of its own for a delivery that could not be taken in: what little is certain,
 * in the inbox, with its bytes.
 */
async function standIn(trx: Db, delivery: Delivery, mail: ParsedMail | null): Promise<string> {
  const ownerId = delivery.owner_id;
  const id = randomUUID();
  const { seq } = await change(trx, ownerId, id);
  const thread = await newThread(trx, ownerId, { topic: '', receivedAt: delivery.received_at });
  await trx
    .insertInto('messages')
    .values({
      id,
      owner_id: ownerId,
      thread_id: thread,
      blob: delivery.blob,
      direction: 'in',
      fingerprint: `delivery:${delivery.id}`,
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
      verified: false,
      unreadable: true,
      attention: true,
      seen: delivery.seen,
      index_version: INDEX_VERSION,
      created_seq: seq,
    })
    .execute();
  await addLabel(trx, ownerId, id, INBOX);
  return id;
}

const setState = (trx: Db, deliveryId: string, reason: string | null, messageId: string | null) =>
  trx
    .updateTable('deliveries')
    .set({
      state: reason === null ? 'indexed' : 'attention',
      error: reason,
      message_ref: messageId,
      failing_since: reason === null ? null : sql`coalesce(failing_since, now())`,
    })
    .where('id', '=', deliveryId)
    .execute();

/** Lists a delivery that could not be taken in; the next start tries it again. */
async function setAside(
  { db }: IndexDeps,
  deliveryId: string,
  reason: string,
  mail: ParsedMail | null,
): Promise<Indexed> {
  const list = (headers: ParsedMail | null) =>
    db.transaction().execute(async (trx) => {
      const delivery = await held(trx, deliveryId);
      if (!delivery || delivery.state === 'indexed') return done(delivery?.message_ref ?? null);
      const messageId = delivery.message_ref ?? (await standIn(trx, delivery, headers));
      await setState(trx, deliveryId, reason, messageId);
      return { messageId, attention: true, unreadable: false };
    });
  if (!mail) return list(null);
  // Should what the headers say be what cannot be stored, it is listed without them.
  return list(mail).catch(() => list(null));
}

/**
 * Indexes a delivery that waits, or tries again one that needs attention. It fails only
 * when the database cannot even list the message; the delivery then stays as it was.
 */
export async function indexDelivery(deps: IndexDeps, deliveryId: string): Promise<Indexed> {
  let headers: ParsedMail | null = null;
  try {
    const delivery = await deps.db
      .selectFrom('deliveries')
      .selectAll()
      .where('id', '=', deliveryId)
      .executeTakeFirst();
    if (!delivery || delivery.state === 'indexed') return done(delivery?.message_ref ?? null);
    // Read before the transaction: it may take seconds.
    const { mail, reason } = await read(deps, await deps.blobs.get(delivery.blob));
    headers = mail;
    const unreadable = reason !== null;
    const applied = (messageId: string | null): Indexed => ({
      messageId,
      attention: unreadable,
      unreadable,
    });

    return await deps.db.transaction().execute(async (trx) => {
      const current = await held(trx, deliveryId);
      if (!current || current.state === 'indexed') return done(current?.message_ref ?? null);
      // Still not readable: what is listed stays, rather than being made anew each try.
      if (unreadable && current.message_ref) return applied(current.message_ref);
      return applied(await apply(trx, current, mail, reason));
    });
  } catch (error) {
    deps.log.error(`indexing delivery ${deliveryId} failed: ${fault(error)}`);
    return setAside(deps, deliveryId, fault(error), headers);
  }
}
