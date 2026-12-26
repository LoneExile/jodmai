/** Send: the mail is built, stored and recorded at once, and waits out the time to undo. */
import { randomUUID } from 'node:crypto';
import { addressKey, untagged } from '@jodmai/core/address';
import { UnreadableMail } from '@jodmai/core/mime';
import { escapeHtml } from '@jodmai/core/reply';
import { holdBlob } from '../blobs/hold.ts';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import { lockOwner } from '../ingest/derived.ts';
import { recordOutgoing } from '../ingest/outgoing.ts';
import type { MailReader } from '../mail/reader.ts';
import { buildMime, UnsendableAddress } from './mime.ts';
import { takeBack } from './settle.ts';

const DEFAULT_UNDO_SECONDS = 8;
const MOST_UNDO_SECONDS = 60;

export type Refusal =
  | 'gone'
  | 'stale'
  /** A send of it stands, made from a version this page has not seen. */
  | 'sent_elsewhere'
  /** Its last send may have gone: the owner says which before anything more is sent. */
  | 'unconfirmed'
  | 'no_recipients'
  | 'too_many_recipients'
  | 'too_large'
  | 'too_complex'
  | 'from_not_allowed'
  | 'bad_address';

export class SendError extends Error {
  override name = 'SendError';
  readonly code: Refusal;
  constructor(code: Refusal) {
    super(`this draft cannot be sent: ${code}`);
    this.code = code;
  }
}

export type EnqueueDeps = {
  db: Db;
  blobs: BlobStore;
  reader: MailReader;
  clock: () => Date;
  limits: { bytes: number; recipients: number };
};

export type Queued = { outboxId: string; messageId: string | null; sendAfter: Date };

/** The address of his the draft leaves from, and the name that goes with it. */
async function sender(trx: Db, ownerId: string, from: string): Promise<string> {
  const key = addressKey(from);
  const address = await trx
    .selectFrom('addresses')
    .select('display_name')
    .where('owner_id', '=', ownerId)
    .where('address', 'in', [key, untagged(key)])
    .where('can_send', '=', true)
    .where('enabled', '=', true)
    .executeTakeFirst();
  if (!address) throw new SendError('from_not_allowed');
  if (address.display_name) return address.display_name;
  const user = await trx
    .selectFrom('users')
    .select('name')
    .where('id', '=', ownerId)
    .executeTakeFirstOrThrow();
  return user.name;
}

async function undoSeconds(trx: Db, ownerId: string): Promise<number> {
  const row = await trx
    .selectFrom('settings')
    .select('data')
    .where('owner_id', '=', ownerId)
    .executeTakeFirst();
  const chosen = row?.data.undoSeconds;
  return typeof chosen === 'number' && chosen >= 0 && chosen <= MOST_UNDO_SECONDS
    ? chosen
    : DEFAULT_UNDO_SECONDS;
}

/** His words, and under them what a forward sends along. */
function body(draft: {
  body_text: string;
  body_html: string | null;
  quoted_text: string | null;
  quoted_html: string | null;
}): { text: string; html: string | null } {
  const { body_text: words, body_html: written, quoted_text: under, quoted_html: asSent } = draft;
  const text = under ? `${words}\n\n${under}` : words;
  if (!asSent) return { text, html: written };
  const above = written ?? words.split('\n').map(escapeHtml).join('<br>');
  // His words are shown whatever stands under them.
  return {
    text,
    html: `<div style="display:block!important;visibility:visible!important">${above}</div>\n${asSent}`,
  };
}

/**
 * Queues one send of a draft. Asked again while that send stands, or after it went, it
 * answers with the same one and queues nothing.
 *
 * @throws {SendError}
 */
export async function enqueueSend(
  deps: EnqueueDeps,
  ownerId: string,
  draftId: string,
  version: number,
): Promise<Queued> {
  return deps.db.transaction().execute(async (trx) => {
    await lockOwner(trx, ownerId);
    const standing = await trx
      .selectFrom('outbox')
      .select(['id', 'draft_version', 'message_id', 'send_after', 'state'])
      .where('owner_id', '=', ownerId)
      .where('draft_id', '=', draftId)
      .where('state', 'in', ['queued', 'sending', 'sent', 'unknown'])
      .executeTakeFirst();
    if (standing?.state === 'unknown') throw new SendError('unconfirmed');
    if (standing) {
      // Pressed from other words than those that went, or are going.
      if (standing.draft_version !== version) throw new SendError('sent_elsewhere');
      return {
        outboxId: standing.id,
        messageId: standing.message_id,
        sendAfter: standing.send_after,
      };
    }
    const draft = await trx
      .selectFrom('drafts')
      .selectAll()
      .where('id', '=', draftId)
      .where('owner_id', '=', ownerId)
      .forUpdate()
      .executeTakeFirst();
    if (!draft) throw new SendError('gone');
    if (draft.version !== version) throw new SendError('stale');
    const name = await sender(trx, ownerId, draft.from_address);
    const files = await trx
      .selectFrom('draft_files')
      .selectAll()
      .where('draft_id', '=', draftId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    const now = deps.clock();
    const built = await buildMime({
      messageId: `${randomUUID()}@${addressKey(draft.from_address).split('@').pop()}`,
      date: now,
      from: { address: draft.from_address, name },
      to: draft.to_list,
      cc: draft.cc_list,
      bcc: draft.bcc_list,
      subject: draft.subject,
      ...body(draft),
      inReplyTo: draft.in_reply_to,
      references: draft.refs,
      files: await Promise.all(
        files.map(async (file) => ({
          filename: file.filename,
          contentType: file.content_type,
          content: await deps.blobs.get(file.blob),
          contentId: file.content_id,
        })),
      ),
    }).catch((error) => {
      throw error instanceof UnsendableAddress ? new SendError('bad_address') : error;
    });
    if (built.recipients.length === 0) throw new SendError('no_recipients');
    if (built.recipients.length > deps.limits.recipients) {
      throw new SendError('too_many_recipients');
    }
    if (built.wire.length > deps.limits.bytes) throw new SendError('too_large');

    // An earlier try of this draft that failed gives way to this one.
    const failed = await trx
      .selectFrom('outbox')
      .selectAll()
      .where('owner_id', '=', ownerId)
      .where('draft_id', '=', draftId)
      .where('state', '=', 'failed')
      .execute();
    for (const old of failed) await takeBack(trx, old, 'replace', now);

    const stored = await deps.blobs.put(built.stored);
    await holdBlob(trx, deps.blobs, stored, built.stored);
    const messageId = await recordOutgoing(trx, deps.reader, ownerId, {
      raw: built.stored,
      blob: stored.sha256,
      answers: draft.mode === 'forward' ? null : draft.reply_to,
      leaving: draft.leaving,
      at: now,
    }).catch((error) => {
      throw error instanceof UnreadableMail ? new SendError('too_complex') : error;
    });
    const sendAfter = new Date(now.getTime() + (await undoSeconds(trx, ownerId)) * 1000);
    const { id } = await trx
      .insertInto('outbox')
      .values({
        owner_id: ownerId,
        draft_id: draftId,
        draft_version: version,
        message_id: messageId,
        blob: stored.sha256,
        from_address: built.from,
        send_after: sendAfter,
        next_at: sendAfter,
        first_tried_at: null,
        claimed_at: null,
        sent_at: null,
        code: null,
        reason: null,
        provider_message_id: null,
        replaced_by: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('outbox_recipients')
      .values(built.recipients.map((address) => ({ outbox_id: id, address, detail: null })))
      .execute();
    for (const old of failed) {
      await trx.updateTable('outbox').set({ replaced_by: id }).where('id', '=', old.id).execute();
    }
    return { outboxId: id, messageId, sendAfter };
  });
}
