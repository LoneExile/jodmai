/** Turns the bytes of a message into what the app shows. Every message is hostile input. */
import PostalMime, {
  type Address,
  type Attachment,
  addressParser,
  decodeWords,
  type Email,
} from 'postal-mime';
import { authVerdicts } from './auth-results.ts';
import { mergeEncodedWords } from './encoded-words.ts';
import { htmlToText } from './html-text.ts';
import type { Addr, AttachmentPart, ParsedMail } from './types.ts';

export class UnreadableMail extends Error {
  override name = 'UnreadableMail';
}

/** Far above any mail a person sends, far below what hurts the server. */
const LIMITS = { maxNestingDepth: 100, maxPartCount: 2000, maxHeadersSize: 1024 * 1024 };
const MAX_IDS = 100;
/** Text shown for a multipart message whose boundaries never match. */
const MAX_LOST_BODY = 100_000;
const MAX_NAME = 200;
const DEFAULT_NAMES = new Map([
  ['message/rfc822', 'message.eml'],
  ['message/delivery-status', 'delivery-status.txt'],
  ['text/calendar', 'invite.ics'],
]);
// Control characters, and the ones that reorder text so that it reads as something else.
const HIDDEN = /[\p{Cc}\u202a-\u202e\u2066-\u2069\ufeff]/gu;

const visible = (value: string): string =>
  value
    .replace(/[\t\r\n]+/g, ' ')
    .replace(HIDDEN, '')
    .trim();
/** Bodies keep their line breaks; NUL cannot be stored. */
const body = (value: string): string => value.replaceAll('\0', '').replace(/\r\n?/g, '\n');

type Parsed = { email: Email; own: (type: 'plain' | 'html') => boolean };
type TextMap = Map<unknown, Partial<Record<'plain' | 'html', { type: string }[]>>>;

async function read(raw: Uint8Array): Promise<Parsed> {
  const parser = new PostalMime(LIMITS);
  let email: Email;
  try {
    email = await parser.parse(raw);
  } catch (cause) {
    throw new UnreadableMail('the message cannot be read', { cause });
  }
  const named = email.headerLines.some(({ line }) => /^[\x21-\x39\x3b-\x7e]+[ \t]*:/.test(line));
  if (!named) throw new UnreadableMail('the message has no headers');
  // postal-mime writes a missing plain or HTML body from the other one. Which of the two
  // the message really carries only its part tree says.
  const { textMap } = parser as unknown as { textMap: TextMap };
  const own = (type: 'plain' | 'html') =>
    [...textMap.values()].some((entry) => entry[type]?.some((item) => item.type === 'text'));
  return { email, own };
}

function toAddr(address: Address): Addr | null {
  const mailbox = visible(address.address ?? '');
  if (!mailbox.includes('@')) return null;
  const name = visible(address.name ?? '');
  return name ? { address: mailbox, name } : { address: mailbox };
}

const addresses = (list: Address[] | undefined): Addr[] =>
  (list ?? [])
    .flatMap((entry) => entry.group ?? [entry])
    .flatMap((a) => toAddr(a as Address) ?? []);

/** The ids of a `Message-ID`, `References` or `In-Reply-To` value, without brackets. */
function messageIds(value: string | undefined): string[] {
  if (!value) return [];
  let ids = [...value.matchAll(/<([^<>\s]+)>/g)].map((match) => match[1] as string);
  if (ids.length === 0 && /^[^<>\s]+$/.test(value.trim())) ids = [value.trim()];
  ids = ids.map(visible).filter(Boolean);
  // The first id names the thread's root; the newest ones name what is answered.
  return ids.length > MAX_IDS ? [ids[0] as string, ...ids.slice(1 - MAX_IDS)] : ids;
}

function fileName(attachment: Attachment): string {
  const base = visible(attachment.filename ?? '')
    .split(/[/\\]/)
    .at(-1)
    ?.replace(/^[.\s]+/, '');
  if (!base) return DEFAULT_NAMES.get(attachment.mimeType) ?? 'attachment';
  if (base.length <= MAX_NAME) return base;
  const extension = /\.[^.]{1,16}$/.exec(base)?.[0] ?? '';
  return base.slice(0, MAX_NAME - extension.length) + extension;
}

const contentType = (attachment: Attachment): string =>
  /^[\w.+-]+\/[\w.+-]+$/.test(attachment.mimeType)
    ? attachment.mimeType
    : 'application/octet-stream';

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function part(
  attachment: Attachment,
  index: number,
  html: string | null,
): Promise<AttachmentPart> {
  // The default `attachmentEncoding` hands out bytes, never a string.
  const bytes = new Uint8Array(attachment.content as ArrayBuffer);
  const contentId = visible(attachment.contentId ?? '').replace(/^<|>$/g, '') || null;
  return {
    partId: String(index + 1),
    filename: fileName(attachment),
    contentType: contentType(attachment),
    size: bytes.byteLength,
    contentId,
    inline: contentId !== null && (html?.includes(`cid:${contentId}`) ?? false),
    sha256: await sha256(bytes),
  };
}

function date(value: string | undefined): Date | null {
  const parsed = new Date(value ?? '');
  const year = parsed.getUTCFullYear();
  return year >= 1970 && year <= 9999 ? parsed : null;
}

/** A multipart message that yields no part at all still shows what follows its headers. */
function lostBody(raw: Uint8Array, header: (name: string) => string | undefined): string {
  if (!/^\s*multipart\//i.test(header('content-type') ?? '')) return '';
  const source = new TextDecoder().decode(raw.subarray(0, MAX_LOST_BODY));
  const blank = /\r?\n\r?\n/.exec(source);
  return blank ? source.slice(blank.index + blank[0].length) : '';
}

/**
 * @param opts.trustedAuthServId the receiving server whose `Authentication-Results` count.
 * @throws {UnreadableMail} when the bytes are not a message, or one built to exhaust the reader.
 */
export async function parseMail(
  raw: Uint8Array,
  opts: { trustedAuthServId?: string } = {},
): Promise<ParsedMail> {
  const { email, own } = await read(raw);
  const header = (name: string): string | undefined =>
    email.headers.find((h) => h.key === name)?.value;
  const html = own('html') ? body(email.html ?? '') : null;
  let text = own('plain') || html === null ? (email.text ?? '') : htmlToText(html);
  if (!text && html === null && email.attachments.length === 0) text = lostBody(raw, header);
  /** A header value with words cut inside a character made whole, when there were any. */
  const whole = (name: string): string | null => {
    const value = header(name);
    const merged = value === undefined ? undefined : mergeEncodedWords(value);
    return merged === undefined || merged === value ? null : merged;
  };
  const list = (name: string, parsed: Address[] | undefined): Addr[] => {
    const merged = whole(name);
    return addresses(merged === null ? parsed : addressParser(merged));
  };
  const subject = whole('subject');
  const from = list('from', email.from ? [email.from] : []);
  const listId = header('list-id');
  return {
    messageId: messageIds(header('message-id'))[0] ?? null,
    inReplyTo: messageIds(header('in-reply-to')),
    references: messageIds(header('references')),
    from: from[0] ?? null,
    replyTo: list('reply-to', email.replyTo),
    to: list('to', email.to),
    cc: list('cc', email.cc),
    bcc: list('bcc', email.bcc),
    subject: visible(subject === null ? (email.subject ?? '') : decodeWords(subject)),
    date: date(email.date),
    text: body(text),
    html,
    parts: await Promise.all(email.attachments.map((a, i) => part(a, i, html))),
    listId: listId ? visible(/<([^<>]*)>/.exec(listId)?.[1] ?? listId) || null : null,
    listPost: visible(header('list-post') ?? '') || null,
    listUnsubscribe: header('list-unsubscribe') !== undefined,
    precedence: visible(header('precedence') ?? '').toLowerCase() || null,
    autoSubmitted: visible(header('auto-submitted')?.split(';')[0] ?? '').toLowerCase() || null,
    authResults: authVerdicts(header('authentication-results'), opts.trustedAuthServId),
  };
}

/** The decoded bytes of one attachment, addressed by the `partId` `parseMail` gave it. */
export async function readPart(
  raw: Uint8Array,
  partId: string,
): Promise<{ filename: string; contentType: string; bytes: Uint8Array } | null> {
  if (!/^[1-9]\d*$/.test(partId)) return null;
  const { email } = await read(raw);
  const attachment = email.attachments[Number(partId) - 1];
  if (!attachment) return null;
  return {
    filename: fileName(attachment),
    contentType: contentType(attachment),
    bytes: new Uint8Array(attachment.content as ArrayBuffer),
  };
}
