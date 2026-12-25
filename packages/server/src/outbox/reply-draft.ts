/** The draft a reply or a forward starts as, made from the message itself. */
import type { Replaced, ReplyAddress } from '@jodmai/core/api';
import { buildReply, escapeHtml, quoteForReply, type ReplyMode } from '@jodmai/core/reply';
import { impersonationSigns } from '@jodmai/core/sender';
import type { Addr, ParsedMail } from '@jodmai/core/types';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import { fault, lockOwner, sendStateOf } from '../ingest/derived.ts';
import type { Log } from '../log.ts';
import { judgeMessage } from '../mail/queries.ts';
import type { MailReader } from '../mail/reader.ts';
import { readSettings } from '../mail/settings.ts';
import { DraftError, keepFile, type NewFile, ownAddresses, replaceDraft } from './drafts.ts';
import { stripBcc } from './mime.ts';

export type ReplyDeps = { db: Db; blobs: BlobStore; reader: MailReader; log: Log };

const named = (one: Addr) => (one.name ? `${one.name} <${one.address}>` : one.address);

/** A name that reads as another address is left behind: the address speaks for itself. */
const honest = (one: Addr): Addr =>
  impersonationSigns({ from: one }).includes('name_address_mismatch')
    ? { address: one.address }
    : one;

/** What a forward says above the mail it sends on. Its Bcc is nobody's business. */
function header(mail: ParsedMail, subject: string, at: string): string[] {
  return [
    ...(mail.from ? [`From: ${named(mail.from)}`] : []),
    `Date: ${at}`,
    `Subject: ${subject}`,
    ...(mail.to.length > 0 ? [`To: ${mail.to.map(named).join(', ')}`] : []),
    ...(mail.cc.length > 0 ? [`Cc: ${mail.cc.map(named).join(', ')}`] : []),
  ];
}

/** Whom an answer to a message goes to, and from which address: one logic for both layouts. */
async function addressed(
  { db, blobs, reader, log }: ReplyDeps,
  ownerId: string,
  request: { messageId: string; mode: ReplyMode },
) {
  const message = await db
    .selectFrom('messages')
    .select([
      'id',
      'blob',
      'direction',
      'wire_id',
      'subject',
      'from_name',
      'from_addr',
      'received_at',
      'sent_at',
      'body_text',
    ])
    .where('id', '=', request.messageId)
    .where('owner_id', '=', ownerId)
    .executeTakeFirst();
  if (!message) throw new DraftError('gone');
  const forward = request.mode === 'forward';
  const raw = await blobs.get(message.blob);
  // A forward takes the whole mail with it; a reply needs only what its headers say.
  let whole = true;
  const mail = await (forward ? reader.parse(raw) : reader.headers(raw)).catch(async (error) => {
    log.error(`a mail to be sent on could not be read whole: ${fault(error)}`);
    whole = false;
    return reader.headers(raw);
  });

  const addresses = await ownAddresses(db, ownerId);
  if (!addresses.fallback) throw new DraftError('no_sender');
  const delivery = await db
    .selectFrom('deliveries')
    .select('envelope_to')
    .where('message_ref', '=', message.id)
    .where('envelope_to', 'is not', null)
    .orderBy('claims', 'desc')
    .executeTakeFirst();
  // The id the world knows it by. What was sent from here is known by the provider's, and
  // where that was never heard, by none. A hashed id is ours alone and is never written.
  const own = await sendStateOf(db, message.id);
  const wire = message.wire_id && !message.wire_id.startsWith('sha256:') ? message.wire_id : null;
  const wireId = wire ?? (own ? null : mail.messageId);
  const reply = buildReply({
    target: {
      wireId,
      references: mail.references.length > 0 ? mail.references : mail.inReplyTo.slice(0, 1),
      from: mail.from,
      replyTo: mail.replyTo,
      to: mail.to,
      cc: mail.cc,
      bcc: mail.bcc,
      subject: mail.subject || message.subject,
      direction: message.direction,
      deliveredTo: delivery?.envelope_to ?? null,
      listPost: mail.listPost,
    },
    me: addresses.all,
    sendable: addresses.sendable,
    fallbackFrom: addresses.fallback,
    mode: request.mode,
  });
  return { message, raw, mail, whole, addresses, reply, forward };
}

/** What the answer would be addressed with, shown before a word of it is written. */
export async function replyAddress(
  deps: ReplyDeps,
  ownerId: string,
  request: { messageId: string; mode: ReplyMode },
): Promise<ReplyAddress> {
  const { reply } = await addressed(deps, ownerId, request);
  return {
    messageId: request.messageId,
    from: reply.from,
    to: reply.to.map(honest),
    cc: reply.cc.map(honest),
    bcc: reply.bcc.map(honest),
    subject: reply.subject,
  };
}

export async function replyDraft(
  deps: ReplyDeps,
  ownerId: string,
  request: {
    messageId: string;
    mode: ReplyMode;
    timeZone?: string;
    /** His words kept apart from what goes under them, as for a line typed in a conversation. */
    apart?: boolean;
    replaces?: Replaced;
  },
): Promise<string> {
  const { db, blobs, reader, log } = deps;
  const { message, raw, mail, whole, addresses, reply, forward } = await addressed(
    deps,
    ownerId,
    request,
  );

  const signs = forward || (await readSettings(db, ownerId)).signOnReplies;
  const signature = signs ? addresses.signature(reply.from) : '';
  const signed = signature ? `-- \n${signature}` : '';
  const signedHtml = signature
    ? `<p>-- <br>${signature.split('\n').map(escapeHtml).join('<br>')}</p>`
    : '';
  const at = message.sent_at ?? message.received_at;
  const author = mail.from ? named(mail.from) : (message.from_name ?? message.from_addr ?? '');
  const writer = mail.from && honest(mail.from);
  const quote = quoteForReply({
    at,
    name: writer?.name || writer?.address || author,
    text: message.body_text,
    ...(request.timeZone && { timeZone: request.timeZone }),
  });
  const apart = !forward && request.apart === true;
  const under = [...(signed ? [signed, ''] : []), quote.text].join('\n');
  const text = forward ? signed && `\n\n${signed}` : apart ? '' : `\n\n${under}`;
  const html = forward || apart ? null : `<p></p>${signedHtml}${quote.html}`;
  let quotedText: string | null = apart ? under : null;
  let quotedHtml: string | null = apart ? `${signedHtml}${quote.html}` : null;
  const files: NewFile[] = [];
  if (forward) {
    const lines = header(mail, mail.subject || message.subject, mail.dateText ?? at.toUTCString());
    quotedText = `---------- Forwarded message ----------\n${lines.join('\n')}\n\n${message.body_text}`;
    if (whole && mail.html !== null) {
      const verdict = await judgeMessage(db, ownerId, message.id);
      // One that cannot be made fit to stand under his words goes on as plain text alone.
      const original = await reader
        .forward(mail.html, verdict?.marks.suspicious ?? false)
        .catch((error) => {
          log.error(`a mail to be sent on lost its formatting: ${fault(error)}`);
          return null;
        });
      if (original !== null) {
        quotedHtml = `<p>---------- Forwarded message ----------<br>${lines.map(escapeHtml).join('<br>')}</p>\n${original}`;
      }
    }
    if (whole) {
      for (const part of mail.parts) {
        const read = await reader.part(message.blob, async () => raw, part.partId);
        if (!read) continue;
        files.push({
          filename: part.filename,
          contentType: part.contentType,
          bytes: read.bytes,
          contentId: part.placed ? part.contentId : null,
        });
      }
    } else {
      // Unreadable or too much to take apart: it goes along as it came.
      files.push({
        filename: 'original.eml',
        contentType: 'application/octet-stream',
        bytes: stripBcc(raw),
      });
    }
  }

  return db.transaction().execute(async (trx) => {
    await lockOwner(trx, ownerId);
    const { id } = await trx
      .insertInto('drafts')
      .values({
        owner_id: ownerId,
        mode: request.mode,
        reply_to: message.id,
        from_address: reply.from,
        to_list: JSON.stringify(reply.to.map(honest)),
        cc_list: JSON.stringify(reply.cc.map(honest)),
        bcc_list: JSON.stringify(reply.bcc.map(honest)),
        subject: reply.subject,
        body_text: text,
        body_html: html,
        quoted_text: quotedText,
        quoted_html: quotedHtml,
        in_reply_to: reply.inReplyTo,
        refs: reply.references,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const file of files) await keepFile(trx, blobs, ownerId, id, file);
    if (request.replaces) await replaceDraft(trx, ownerId, request.replaces, id, new Date());
    return id;
  });
}
