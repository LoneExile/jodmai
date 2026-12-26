/**
 * All that is derived from a message's raw mail: its words, parts, people and place in its
 * conversation, and how far that has come. It is written when the message is first made,
 * and after that by rebuild() alone, whatever the reason. What the owner did to a message,
 * where it is, its labels, read and star, is never touched here.
 */
import { randomUUID } from 'node:crypto';
import { addressKey, untagged } from '@jodmai/core/address';
import { UnreadableMail } from '@jodmai/core/mime';
import type { ParsedMail } from '@jodmai/core/types';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../db/client.ts';
import type { DB, Derived } from '../db/schema.ts';
import { placeForged } from './chats.ts';
import type { IndexDeps } from './index-message.ts';
import { INDEX_VERSION, prepare } from './prepare.ts';
import { ensurePeople } from './records.ts';
import { searchDoc } from './search-doc.ts';
import { placeMail } from './thread.ts';

export type Delivery = Selectable<DB['deliveries']>;
export type Prepared = Awaited<ReturnType<typeof prepare>>;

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
  tooComplex: false,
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
export async function read({ reader, log, trustedAuthServId }: IndexDeps, raw: Uint8Array) {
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

async function readStored(deps: IndexDeps, blob: string) {
  try {
    return await read(deps, await deps.blobs.get(blob));
  } catch (error) {
    deps.log.error(`the bytes of a message could not be read: ${fault(error)}`);
    return { mail: null, reason: 'its bytes could not be read' };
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

/** One of an owner's messages is worked on at a time: no thread or person is made twice. */
export const lockOwner = (trx: Db, ownerId: string) =>
  sql`select pg_advisory_xact_lock(hashtext(${`index:${ownerId}`}))`.execute(trx);

/** For a mail queued on this server: whether it has gone. Null for any other mail. */
export async function sendStateOf(db: Db, messageId: string): Promise<'sent' | 'unsent' | null> {
  const sends = await db
    .selectFrom('outbox')
    .select('state')
    .where('message_id', '=', messageId)
    .execute();
  if (sends.length === 0) return null;
  return sends.some((send) => send.state === 'sent') ? 'sent' : 'unsent';
}

/** A mail of this server's own sending arrived from nowhere. */
export const sentArrival = (blob: string, at: Date, unreadable = false) => ({
  blob,
  receivedAt: at,
  auth: { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' } as const,
  imported: false,
  fromSent: true,
  junk: false,
  unreadable,
});

/** Read from the delivery alone, so that it does not matter who indexes it, or when. */
export const arrivalOf = (delivery: Delivery, unreadable: boolean) => ({
  key: delivery.mail_key,
  blob: delivery.blob,
  receivedAt: delivery.received_at,
  auth: { spf: delivery.spf, dkim: delivery.dkim, dmarc: delivery.dmarc },
  imported: delivery.folder !== null,
  fromSent: delivery.from_sent,
  junk: delivery.label_system === 'junk',
  unreadable,
  restored: delivery.restored,
});

export const change = (trx: Db, ownerId: string, messageId: string) =>
  trx
    .insertInto('changes')
    .values({ owner_id: ownerId, kind: 'message', ref: messageId })
    .returning('seq')
    .executeTakeFirstOrThrow();

export const others = (
  participants: Prepared['participants'],
  mine: (address: string) => boolean,
  roles: string[],
) =>
  participants
    .filter((p) => roles.includes(p.role) && !mine(p.address))
    .map((p) => ({ address: p.address, ...(p.name && { name: p.name }) }));

/** Writes who a message names and what it carries, and lists those people. */
export async function writeParts(
  trx: Db,
  ownerId: string,
  messageId: string,
  { message, participants, attachments }: Prepared,
  mine: (address: string) => boolean,
  attachmentIds = new Map<string, string>(),
  unsent = false,
  leaving: string | null = null,
): Promise<void> {
  await ensurePeople(trx, ownerId, others(participants, mine, ['from', 'to', 'cc', 'bcc']), false);
  // Who the owner wrote to is someone he knows; a mail still waiting to go may never go, and
  // the address a list gave to be left at is not one he chose.
  const written =
    message.direction === 'out' && !unsent
      ? others(participants, mine, ['to', 'cc', 'bcc']).filter(
          (one) => addressKey(one.address) !== leaving,
        )
      : [];
  await ensurePeople(trx, ownerId, written, true);
  if (participants.length > 0) {
    await trx
      .insertInto('message_participants')
      .values(participants.map((p) => ({ ...p, message_id: messageId, owner_id: ownerId })))
      .execute();
  }
  if (written.length > 0) await placeForged(trx, ownerId, written);
  if (attachments.length > 0) {
    await trx
      .insertInto('attachments')
      .values(
        attachments.map((a) => ({
          ...a,
          // A part keeps its id, so that a link to it still works.
          id: attachmentIds.get(a.part_id) ?? randomUUID(),
          message_id: messageId,
          owner_id: ownerId,
        })),
      )
      .execute();
  }
  await trx
    .updateTable('messages')
    .set({
      // Lowered here, so that a search compares with `like`: `ilike` lowers every row each time.
      search: sql`lower(${searchDoc(
        message,
        participants,
        // A picture shown in the text is no file to be looked for by its name.
        attachments.filter((a) => !a.placed).map((a) => a.filename),
      )})`,
    })
    .where('id', '=', messageId)
    .execute();
}

type Message = {
  id: string;
  owner_id: string;
  blob: string;
  fingerprint: string;
  received_at: Date;
  leaving: string | null;
};

/** The deliveries of a message, the one it was made from first. */
const copiesOf = (db: Db, message: Message) =>
  db
    .selectFrom('deliveries')
    .selectAll()
    .where('owner_id', '=', message.owner_id)
    .where((eb) =>
      eb.or([eb('mail_key', '=', message.fingerprint), eb('message_ref', '=', message.id)]),
    )
    .orderBy(sql`mail_key = ${message.fingerprint} and claims`, 'desc')
    .orderBy('received_at')
    .orderBy('id')
    .execute();

/** Replaces all that a message has from its raw mail by what this reading of it says. */
async function rewrite(
  trx: Db,
  message: Message,
  was: 'in' | 'out',
  mail: ParsedMail,
  complete: boolean,
): Promise<void> {
  const copies = await copiesOf(trx, message);
  const first = copies[0];
  // What was sent from here is made of its own file, whatever copies came back.
  const sending = await sendStateOf(trx, message.id);
  const arrival = sending
    ? sentArrival(message.blob, message.received_at, !complete)
    : first && arrivalOf(first, !complete);
  if (!arrival) return;
  const mine = await ownerAddresses(trx, message.owner_id);
  const prepared = await prepare(mail, arrival, mine);
  // The facts of its arrival stay as they are, and so does what sending wrote.
  const {
    blob: _blob,
    received_at: _received,
    imported: _imported,
    fingerprint: _fingerprint,
    wire_id: _wire,
    derived: _derived,
    index_version: _version,
    direction: _direction,
    ...content
  } = prepared.message;
  // The owner's, once that is known: by its From line, in a folder of sent mail.
  const out = was === 'out' || (content.mine && copies.some((copy) => copy.from_sent));
  const direction = out ? ('out' as const) : ('in' as const);
  const { id, owner_id: ownerId } = message;
  await trx
    .updateTable('messages')
    .set({ ...content, direction })
    .where('id', '=', id)
    .execute();
  const kept = await trx
    .selectFrom('attachments')
    .select(['id', 'part_id'])
    .where('message_id', '=', id)
    .execute();
  await trx.deleteFrom('message_citations').where('message_id', '=', id).execute();
  await trx.deleteFrom('message_participants').where('message_id', '=', id).execute();
  await trx.deleteFrom('attachments').where('message_id', '=', id).execute();
  if (sending) {
    await trx.updateTable('messages').set({ verified: true }).where('id', '=', id).execute();
  }
  await writeParts(
    trx,
    ownerId,
    id,
    { ...prepared, message: { ...prepared.message, direction } },
    mine,
    new Map(kept.map((row) => [row.part_id, row.id])),
    sending === 'unsent',
    message.leaving,
  );
  await placeMail(trx, ownerId, id);
}

/**
 * Makes anew all that is derived from a message's raw mail. It may be run at any time: a
 * retry, the update after a new version and `jodmai reindex` all do it by this. A reading
 * that fails leaves what an earlier one found, and the message to be tried again.
 *
 * @returns how far the message now is; null when there is none
 */
export async function rebuild(deps: IndexDeps, messageId: string): Promise<Derived | null> {
  const message = await deps.db
    .selectFrom('messages')
    .select(['id', 'owner_id', 'blob', 'fingerprint', 'received_at', 'leaving'])
    .where('id', '=', messageId)
    .executeTakeFirst();
  if (!message) return null;
  // Read before the transaction: it may take seconds. Its own bytes, else another copy's.
  let reading = await readStored(deps, message.blob);
  if (reading.reason !== null) {
    for (const copy of await copiesOf(deps.db, message)) {
      if (copy.blob === message.blob) continue;
      const other = await readStored(deps, copy.blob);
      if (other.reason === null || !reading.mail) reading = other;
      if (other.reason === null) break;
    }
  }
  const { mail, reason } = reading;
  return deps.db.transaction().execute(async (trx) => {
    await lockOwner(trx, message.owner_id);
    const current = await trx
      .selectFrom('messages')
      .select(['direction', 'index_version'])
      .where('id', '=', messageId)
      .forUpdate()
      .executeTakeFirst();
    if (!current) return null;
    // What was once read whole is not replaced by less.
    if (mail && (reason === null || current.index_version === 0)) {
      await rewrite(trx, message, current.direction, mail, reason === null);
    }
    await trx
      .updateTable('messages')
      .set(
        reason === null
          ? {
              derived: 'done',
              derived_error: null,
              failing_since: null,
              index_version: INDEX_VERSION,
            }
          : {
              derived: 'attention',
              derived_error: reason,
              failing_since: sql`coalesce(failing_since, now())`,
            },
      )
      .where('id', '=', messageId)
      .execute();
    await change(trx, message.owner_id, messageId);
    return reason === null ? 'done' : 'attention';
  });
}

/** How far a message is; one that an earlier version made waits to be made anew. */
export async function stateOf(db: Db, messageId: string): Promise<Derived | null> {
  const row = await db
    .selectFrom('messages')
    .select(['derived', 'index_version'])
    .where('id', '=', messageId)
    .executeTakeFirst();
  if (!row) return null;
  return row.derived === 'done' && row.index_version < INDEX_VERSION ? 'waiting' : row.derived;
}
