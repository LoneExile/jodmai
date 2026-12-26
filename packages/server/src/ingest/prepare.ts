/**
 * What is stored of a parsed message. Every field is the sender's to choose: nothing goes
 * on that the database or one of its indexes would refuse, so no message can get stuck.
 */
import { createHash } from 'node:crypto';
import { addressKey } from '@jodmai/core/address';
import { fingerprint } from '@jodmai/core/fingerprint';
import { splitText, visibleText } from '@jodmai/core/quote';
import { hasFailed, isAuthentic, isAutomated } from '@jodmai/core/sender';
import { normalizeSubject } from '@jodmai/core/subject';
import type { Addr, AuthVerdicts, ParsedMail } from '@jodmai/core/types';
import type { ParticipantRole } from '../db/schema.ts';
import { kept, type Restored } from './state.ts';

export const INDEX_VERSION = 1;

/** What is known of a message besides its bytes. */
export type Arrival = {
  blob: string;
  receivedAt: Date;
  /** The verdicts that came with the delivery, apart from the message. */
  auth: AuthVerdicts;
  imported: boolean;
  /** Found in the Sent folder of an import. */
  fromSent: boolean;
  /** Found in a junk folder of an import: not trusted for having been kept. */
  junk?: boolean;
  unreadable: boolean;
  /** Which message it is a copy of, where that was settled when it was taken in. */
  key?: string;
  /** It comes from an export of this app. */
  restored?: Restored | null;
};

const MAX_ID = 998;
const MAX_ADDRESS = 320;
const MAX_SUBJECT = 2000;
const MAX_TOPIC = 500;
const MAX_NAME = 200;
const MAX_FIELD = 500;
const MAX_DOMAIN = 253;
const PREVIEW = 200;
const DAY = 86_400_000;

const cut = (value: string, max: number) => value.replaceAll('\0', '').slice(0, max).toWellFormed();
const optional = (value: string | null | undefined, max: number) =>
  value ? cut(value, max) : null;
/** An address is kept whole or not at all: a shortened one would be another one. */
const whole = (value: string, max: number) => value.length <= max && !value.includes('\0');
/**
 * A message id as it is stored and compared: itself if it is short printable ASCII, else
 * its hash, so that no header is too long or too strange to keep.
 */
export const idKey = (id: string) =>
  id.length <= MAX_ID && /^[ -~]*$/.test(id)
    ? id
    : `sha256:${createHash('sha256').update(id).digest('hex')}`;
const address = (value: Addr | null) => (value && whole(value.address, MAX_ADDRESS) ? value : null);

/**
 * A date a message can have been written on: not before 1970, and not after it was
 * received, give or take a day of clocks and time zones.
 */
const possible = (date: Date | null, receivedAt: Date) =>
  date && date.getTime() >= 0 && date.getTime() <= receivedAt.getTime() + DAY ? date : null;

function participants(mail: ParsedMail) {
  const roles: [ParticipantRole, (Addr | null)[]][] = [
    ['from', [mail.from]],
    ['to', mail.to],
    ['cc', mail.cc],
    ['bcc', mail.bcc],
    ['reply-to', mail.replyTo],
  ];
  return roles.flatMap(([role, list]) =>
    list
      .flatMap((entry) => address(entry) ?? [])
      .map((entry, position) => ({
        role,
        position,
        address: cut(entry.address, MAX_ADDRESS),
        address_key: cut(addressKey(entry.address), MAX_ADDRESS),
        name: optional(entry.name, MAX_NAME),
      })),
  );
}

/** The HTML as it is kept for showing, unless it is more than a page can lay out. */
function shown({ html, tooComplex }: ParsedMail) {
  return {
    html: html === null || tooComplex ? null : html.replaceAll('\0', '').toWellFormed(),
    too_complex: tooComplex,
  };
}

export async function prepare(
  mail: ParsedMail,
  arrival: Arrival,
  mine: (address: string) => boolean,
) {
  const from = address(mail.from);
  const read = mail.authResults;
  const silent = read.spf === 'unknown' && read.dkim === 'unknown' && read.dmarc === 'unknown';
  // The receiving server's header counts first; without one, what came with the delivery.
  // Imported mail did not pass our receiving server: a header naming it is the sender's own.
  // What an export of this app says was made of its sender stands as it was made. Where that
  // is lost, it is not taken for proven, and a failure its own header names is believed.
  const said = kept(arrival.restored);
  const lost = arrival.restored !== undefined && arrival.restored !== null && !said;
  const auth: AuthVerdicts = said
    ? {
        spf: said.spf,
        dkim: said.dkim,
        dmarc: said.dmarc,
        ...(said.spfDomain !== null && { spfDomain: said.spfDomain }),
        dkimDomains: said.dkimDomains,
      }
    : silent || arrival.imported
      ? arrival.auth
      : read;
  const written = possible(mail.date, arrival.receivedAt);
  // What the header said is kept when it cannot be the time.
  const dateText = written ? null : mail.dateText;
  const subject = cut(mail.subject, MAX_SUBJECT);
  const text = mail.text.replaceAll('\0', '');
  const split = splitText(text, subject);
  const preview = visibleText(text, split).slice(0, 1000).replace(/\s+/g, ' ').trim();

  // The owner sent it: a From line alone does not say so. Found among sent mail with no
  // words to be read, it is taken for his.
  const direction =
    arrival.fromSent && (from ? mine(from.address) : arrival.unreadable)
      ? ('out' as const)
      : ('in' as const);

  const message = {
    blob: arrival.blob,
    direction,
    // Copies of one message share this; what cannot be read is told apart by its bytes.
    fingerprint:
      arrival.key ?? (arrival.unreadable ? `raw:${arrival.blob}` : await fingerprint(mail)),
    wire_id: null,
    message_id: mail.messageId ? idKey(mail.messageId) : null,
    in_reply_to: mail.inReplyTo.map(idKey),
    refs: mail.references.map(idKey),
    from_addr: from ? from.address : null,
    from_key: from ? cut(addressKey(from.address), MAX_ADDRESS) : null,
    mine: from !== null && mine(from.address),
    from_name: optional(from?.name, MAX_NAME),
    subject,
    topic: cut(normalizeSubject(subject), MAX_TOPIC),
    sent_at: written ?? (dateText ? arrival.receivedAt : null),
    date_text: dateText,
    // Our own time of receiving it, never the date the sender wrote: threads go by it.
    received_at: arrival.receivedAt,
    body_text: text.toWellFormed(),
    preview: cut(preview, PREVIEW),
    quote_start: split.quoteStart,
    signature_start: split.signatureStart,
    has_html: mail.html !== null,
    ...shown(mail),
    has_layout: mail.html !== null && /<(table|style)\b/i.test(mail.html),
    list_id: optional(mail.listId, MAX_FIELD),
    list_post: optional(mail.listPost, MAX_FIELD),
    list_unsubscribe: mail.listUnsubscribe,
    precedence: optional(mail.precedence, MAX_FIELD),
    auto_submitted: optional(mail.autoSubmitted, MAX_FIELD),
    spf: auth.spf,
    dkim: auth.dkim,
    dmarc: auth.dmarc,
    spf_domain: optional(auth.spfDomain, MAX_DOMAIN),
    dkim_domains: (auth.dkimDomains ?? []).map((domain) => cut(domain, MAX_DOMAIN)),
    // Imported mail is exempt from the sender check, unless it was kept as junk, or is one
    // received whose exported state is lost.
    verified:
      said?.verified ??
      ((arrival.imported && !arrival.junk && (!lost || direction === 'out')) ||
        (from !== null && isAuthentic(auth, from.address))),
    suspect: said?.suspicious ?? (lost && from !== null && hasFailed(read, from.address)),
    imported: said?.imported ?? arrival.imported,
    automated: isAutomated(mail),
    unreadable: arrival.unreadable,
    derived: arrival.unreadable ? ('attention' as const) : ('done' as const),
    index_version: arrival.unreadable ? 0 : INDEX_VERSION,
  };
  const attachments = mail.parts.map((part) => ({
    part_id: part.partId,
    filename: cut(part.filename, MAX_FIELD),
    content_type: cut(part.contentType, MAX_NAME),
    size: part.size,
    content_id: optional(part.contentId, MAX_ID),
    placed: part.placed,
  }));
  return { message, participants: participants(mail), attachments };
}
