/**
 * Mail being written. A change names the version it was made on, so that two devices do not
 * write over each other, and nothing changes while a send of the draft stands.
 */
import { addressKey, untagged } from '@jodmai/core/address';
import type { Draft, DraftListed, Replaced } from '@jodmai/core/api';
import { htmlToText } from '@jodmai/core/html-text';
import type { Addr } from '@jodmai/core/types';
import { sql } from 'kysely';
import { holdBlob } from '../blobs/hold.ts';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import { lockOwner } from '../ingest/derived.ts';
import { knownMarks } from '../mail/queries.ts';
import { takeBack, unused } from './settle.ts';
import { sendStates } from './state.ts';

export class DraftError extends Error {
  override name = 'DraftError';
  readonly code: 'gone' | 'stale' | 'locked' | 'too_large' | 'no_sender';
  constructor(code: DraftError['code']) {
    super(`the draft: ${code}`);
    this.code = code;
  }
}

/** What he writes; the rest of a draft is settled when it is made. */
export type Written = {
  from?: string;
  to?: Addr[];
  cc?: Addr[];
  bcc?: Addr[];
  subject?: string;
  text?: string;
  html?: string | null;
};

const PREVIEW = 200;
const LIST = 200;

const columns = ({ from, to, cc, bcc, subject, text, html }: Written) => ({
  ...(from !== undefined && { from_address: from }),
  ...(to && { to_list: JSON.stringify(to) }),
  ...(cc && { cc_list: JSON.stringify(cc) }),
  ...(bcc && { bcc_list: JSON.stringify(bcc) }),
  ...(subject !== undefined && { subject }),
  ...words(text, html),
});

/**
 * The two forms of his words go together, or one of them would be sent as it was before:
 * plain words alone end the formatting, and HTML alone gives the plain ones too.
 */
function words(text: string | undefined, html: string | null | undefined) {
  if (text !== undefined) return { body_text: text, body_html: html ?? null };
  if (typeof html === 'string') return { body_text: htmlToText(html), body_html: html };
  return html === null ? { body_html: null } : {};
}

/** The addresses of the owner: all, those he can send from, and the one a new mail takes. */
export async function ownAddresses(db: Db, ownerId: string) {
  const rows = await db
    .selectFrom('addresses')
    .select(['address', 'kind', 'can_send', 'enabled', 'signature'])
    .where('owner_id', '=', ownerId)
    .orderBy('address')
    .execute();
  const usable = rows.filter((row) => row.can_send && row.enabled);
  const primary = usable.find((row) => row.kind === 'primary') ?? usable[0];
  return {
    all: new Set(rows.map((row) => row.address)),
    sendable: new Set(usable.map((row) => row.address)),
    fallback: primary?.address,
    signature(address: string): string {
      const key = addressKey(address);
      const own =
        rows.find((row) => row.address === key) ??
        rows.find((row) => row.address === untagged(key));
      return own?.signature.trim() ?? '';
    },
  };
}

/** A send that stands: the draft is its, until it went or was undone. */
const standing = (trx: Db, ownerId: string, draftId: string) =>
  trx
    .selectFrom('outbox')
    .select('id')
    .where('owner_id', '=', ownerId)
    .where('draft_id', '=', draftId)
    .where('state', 'in', ['queued', 'sending', 'unknown'])
    .executeTakeFirst();

/** The draft held for a change, at the version the change was made on if one is named. */
async function open(trx: Db, ownerId: string, id: string, version?: number) {
  await lockOwner(trx, ownerId);
  const draft = await trx
    .selectFrom('drafts')
    .select(['id', 'version'])
    .where('id', '=', id)
    .where('owner_id', '=', ownerId)
    .forUpdate()
    .executeTakeFirst();
  if (!draft) throw new DraftError('gone');
  if (await standing(trx, ownerId, id)) throw new DraftError('locked');
  if (version !== undefined && draft.version !== version) throw new DraftError('stale');
  return draft;
}

const touched = (trx: Db, id: string, now: Date, more: Record<string, unknown> = {}) =>
  trx
    .updateTable('drafts')
    .set({ ...more, version: sql`version + 1`, updated_at: now })
    .where('id', '=', id)
    .returning('version')
    .executeTakeFirstOrThrow();

export async function createDraft(
  db: Db,
  ownerId: string,
  written: Written,
  {
    apart = false,
    replaces,
    now = new Date(),
    leaving,
  }: {
    /** The list's address the mail asks to leave: see the column. */
    leaving?: string;
    /** The signature is kept apart from his words, as for a line typed in a conversation. */
    apart?: boolean;
    replaces?: Replaced;
    now?: Date;
  } = {},
): Promise<string> {
  const addresses = await ownAddresses(db, ownerId);
  const from = written.from ?? addresses.fallback;
  if (!from) throw new DraftError('no_sender');
  const signature = addresses.signature(from);
  const signed = signature ? `-- \n${signature}` : '';
  return db.transaction().execute(async (trx) => {
    await lockOwner(trx, ownerId);
    const { id } = await trx
      .insertInto('drafts')
      .values({
        owner_id: ownerId,
        reply_to: null,
        from_address: from,
        body_html: null,
        in_reply_to: null,
        body_text: signed && !apart ? `\n\n${signed}` : '',
        quoted_text: signed && apart ? signed : null,
        ...columns(written),
        leaving: leaving ? addressKey(leaving) : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (replaces) await replaceDraft(trx, ownerId, replaces, id, now);
    return id;
  });
}

export async function updateDraft(
  db: Db,
  ownerId: string,
  id: string,
  version: number,
  written: Written,
  now: Date,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await open(trx, ownerId, id, version);
    await touched(trx, id, now, columns(written));
  });
}

/** Under the owner's hold: gives up an open draft, and with it a failed send of it. */
async function drop(trx: Db, ownerId: string, id: string, now: Date): Promise<void> {
  const failed = await trx
    .selectFrom('outbox')
    .selectAll()
    .where('owner_id', '=', ownerId)
    .where('draft_id', '=', id)
    .where('state', '=', 'failed')
    .execute();
  for (const send of failed) await takeBack(trx, send, 'discard', now);
  const files = await trx
    .selectFrom('draft_files')
    .select('blob')
    .where('draft_id', '=', id)
    .execute();
  await trx.deleteFrom('drafts').where('id', '=', id).execute();
  await unused(
    trx,
    files.map((file) => file.blob),
    now,
  );
}

export async function deleteDraft(
  db: Db,
  ownerId: string,
  id: string,
  version: number,
  now: Date,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await open(trx, ownerId, id, version);
    await drop(trx, ownerId, id, now);
  });
}

/**
 * Under the caller's hold of the owner: a draft gives way to another, which takes over what was
 * attached to it, as when a line is answered another way.
 */
export async function replaceDraft(
  trx: Db,
  ownerId: string,
  old: Replaced,
  by: string,
  now: Date,
): Promise<void> {
  await open(trx, ownerId, old.id, old.version);
  await trx
    .updateTable('draft_files')
    .set({ draft_id: by })
    .where('draft_id', '=', old.id)
    .execute();
  await drop(trx, ownerId, old.id, now);
}

export type NewFile = {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
  contentId?: string | null;
};

/** Keeps the file and gives it to the draft, under the caller's hold of the owner. */
export async function keepFile(
  trx: Db,
  blobs: BlobStore,
  ownerId: string,
  draftId: string,
  file: NewFile,
): Promise<string> {
  const stored = await blobs.put(file.bytes);
  await holdBlob(trx, blobs, stored, file.bytes);
  const { id } = await trx
    .insertInto('draft_files')
    .values({
      draft_id: draftId,
      owner_id: ownerId,
      blob: stored.sha256,
      filename: file.filename,
      content_type: file.contentType,
      size: stored.size,
      content_id: file.contentId ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

/** Refused when the draft's files would be more than `most` bytes together. */
export async function addFile(
  { db, blobs }: { db: Db; blobs: BlobStore },
  ownerId: string,
  draftId: string,
  file: NewFile,
  most: number,
  now: Date,
): Promise<{ id: string; version: number }> {
  return db.transaction().execute(async (trx) => {
    await open(trx, ownerId, draftId);
    const { total } = await trx
      .selectFrom('draft_files')
      .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('size'), sql<string>`0`).as('total'))
      .where('draft_id', '=', draftId)
      .executeTakeFirstOrThrow();
    if (Number(total) + file.bytes.length > most) throw new DraftError('too_large');
    const id = await keepFile(trx, blobs, ownerId, draftId, file);
    const { version } = await touched(trx, draftId, now);
    return { id, version };
  });
}

export async function removeFile(
  db: Db,
  ownerId: string,
  draftId: string,
  fileId: string,
  now: Date,
): Promise<number> {
  return db.transaction().execute(async (trx) => {
    await open(trx, ownerId, draftId);
    const removed = await trx
      .deleteFrom('draft_files')
      .where('id', '=', fileId)
      .where('draft_id', '=', draftId)
      .returning('blob')
      .executeTakeFirst();
    if (!removed) throw new DraftError('gone');
    await unused(trx, [removed.blob], now);
    return (await touched(trx, draftId, now)).version;
  });
}

export async function readDraft(db: Db, ownerId: string, id: string): Promise<Draft | null> {
  const row = await db
    .selectFrom('drafts as d')
    .leftJoin('messages as m', 'm.id', 'd.reply_to')
    .selectAll('d')
    .select('m.thread_id')
    .where('d.id', '=', id)
    .where('d.owner_id', '=', ownerId)
    .executeTakeFirst();
  if (!row) return null;
  const files = await db
    .selectFrom('draft_files')
    .select(['id', 'filename', 'content_type', 'size', 'content_id'])
    .where('draft_id', '=', id)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  const send = await db
    .selectFrom('outbox')
    .select('message_id')
    .where('owner_id', '=', ownerId)
    .where('draft_id', '=', id)
    .where('replaced_by', 'is', null)
    .where('state', '!=', 'cancelled')
    .executeTakeFirst();
  const states = await sendStates(db, send?.message_id ? [send.message_id] : []);
  return {
    id: row.id,
    version: row.version,
    mode: row.mode,
    threadId: row.thread_id,
    from: row.from_address,
    to: row.to_list,
    cc: row.cc_list,
    bcc: row.bcc_list,
    subject: row.subject,
    text: row.body_text,
    html: row.body_html,
    quoted: row.quoted_text,
    files: files.map((file) => ({
      id: file.id,
      filename: file.filename,
      contentType: file.content_type,
      size: file.size,
      inline: file.content_id !== null,
    })),
    send: (send?.message_id && states.get(send.message_id)) || null,
    updatedAt: row.updated_at.toISOString(),
  };
}

/** The drafts, the last written first; those whose send stands are shown where the mail is. */
export async function listDrafts(db: Db, ownerId: string): Promise<DraftListed[]> {
  const { rows } = await sql<{
    id: string;
    subject: string;
    to_list: Addr[];
    thread_id: string | null;
    updated_at: Date;
    preview: string;
    state: DraftListed['state'];
  }>`
    select d.id, d.subject, d.to_list, m.thread_id, d.updated_at,
        left(d.body_text, ${PREVIEW}) as preview, o.state
      from drafts d
      left join messages m on m.id = d.reply_to
      left join outbox o on o.draft_id = d.id and o.replaced_by is null and o.state <> 'cancelled'
      where d.owner_id = ${ownerId}
        and coalesce(o.state, '') not in ('queued', 'sending')
      order by d.updated_at desc
      limit ${LIST}
  `.execute(db);
  const marked = await knownMarks(db, ownerId);
  return rows.map((row) => ({
    id: row.id,
    subject: row.subject,
    to: marked(row.to_list),
    threadId: row.thread_id,
    updatedAt: row.updated_at.toISOString(),
    preview: row.preview,
    state: row.state,
  }));
}
