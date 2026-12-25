/** Turns the bytes of a message into what the app shows. Every message is hostile input. */
import PostalMime, {
  type Address,
  type Attachment,
  addressParser,
  decodeWords,
  type Email,
} from 'postal-mime';
import { pictureLookup } from './api.ts';
import { authVerdicts } from './auth-results.ts';
import { mergeEncodedWords } from './encoded-words.ts';
import { htmlToText } from './html-text.ts';
import { readShown } from './shown.ts';
import type { Addr, AttachmentPart, ParsedMail } from './types.ts';

export class UnreadableMail extends Error {
  override name = 'UnreadableMail';
}

/** A message beyond what is read: kept as it is, and offered for download. */
export class MailTooComplex extends UnreadableMail {
  override name = 'MailTooComplex';
}

/** Far above any mail a person sends, far below what hurts the server. */
const LIMITS = { maxNestingDepth: 100, maxPartCount: 2000, maxHeadersSize: 1024 * 1024 };
const MAX_IDS = 100;
const MAX_ADDRESSES = 1000;
const MAX_TEXT = 1_000_000;
const MAX_NAME_BYTES = 200;
/** Text shown for a multipart message whose boundaries never match. */
const MAX_LOST_BODY = 100_000;
/** Every file has a name, though not every part brings one. */
const DEFAULT_NAMES = new Map([
  ['message/rfc822', 'message.eml'],
  ['message/delivery-status', 'delivery-status.txt'],
  ['text/calendar', 'invite.ics'],
  ['application/pdf', 'attachment.pdf'],
  ['application/pkcs7-signature', 'smime.p7s'],
  ['application/pgp-signature', 'signature.asc'],
  ['application/ms-tnef', 'winmail.dat'],
  ['image/png', 'picture.png'],
  ['image/jpeg', 'picture.jpg'],
  ['image/gif', 'picture.gif'],
]);
// Control characters, and the ones that reorder text so that it reads as something else.
const HIDDEN = /[\p{Cc}\p{Bidi_Control}\ufeff]/gu;
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu;
/** Characters a file system gives another meaning. */
const RESERVED_IN_NAMES = /[<>:"|?*]/g;

const visible = (value: string): string =>
  value
    .replace(/[\t\r\n]+/g, ' ')
    .replace(HIDDEN, '')
    .trim();
/** Bodies keep their line breaks; NUL cannot be stored. */
const body = (value: string): string => value.replaceAll('\0', '').replace(/\r\n?/g, '\n');

/** postal-mime's part tree and the hooks it offers no public name for (pinned version). */
type Node = {
  parentNode?: Node;
  childNodes: Node[];
  contentType: {
    value: string;
    multipart: string | false;
    parsed: { value: string; params: Record<string, string> };
  };
  contentDisposition: { value: string; parsed: { params: Record<string, string> } };
  content: ArrayBuffer | null;
};
type Internals = {
  root: Node;
  textMap: Map<unknown, Partial<Record<'plain' | 'html', { type: string }[]>>>;
  isInlineTextNode(node: Node): boolean;
};

/** A named text part after the body of a mixed message is a file, not more body. */
function isAttachedFile(node: Node): boolean {
  const parent = node.parentNode;
  const named =
    node.contentDisposition.parsed.params.filename ?? node.contentType.parsed.params.name;
  return (
    named !== undefined &&
    parent?.contentType.multipart === 'mixed' &&
    parent.childNodes[0] !== node
  );
}

// postal-mime makes further parsers for forwarded messages, so the hook goes on the class.
const hooks = PostalMime.prototype as unknown as Pick<Internals, 'isInlineTextNode'>;
const inlineText = hooks.isInlineTextNode;
hooks.isInlineTextNode = function (this: Internals, node: Node) {
  return inlineText.call(this, node) && !isAttachedFile(node);
};

type Parsed = {
  email: Email;
  own: (type: 'plain' | 'html') => boolean;
  /** The part an attachment came from, found by its bytes. */
  nodeOf: (content: unknown) => Node | undefined;
};

/** Mail saved by some tools starts with a byte order mark or blank lines. */
function withoutLead(raw: Uint8Array): Uint8Array {
  let start = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf ? 3 : 0;
  while (raw[start] === 13 || raw[start] === 10) start++;
  return raw.subarray(start);
}

async function read(raw: Uint8Array): Promise<Parsed> {
  const parser = new PostalMime(LIMITS);
  const internals = parser as unknown as Internals;
  const email = await parser.parse(raw);
  const named = email.headerLines.some(({ line }) => /^[\x21-\x39\x3b-\x7e]+[ \t]*:/.test(line));
  if (!named) throw new UnreadableMail('the message has no headers');
  listForwarded(email, internals.root);
  // postal-mime writes a missing plain or HTML body from the other one. Which of the two
  // the message really carries only its part tree says.
  const own = (type: 'plain' | 'html') =>
    [...internals.textMap.values()].some((entry) =>
      entry[type]?.some((item) => item.type === 'text'),
    );
  let nodes: Map<unknown, Node> | undefined;
  const nodeOf = (content: unknown) => {
    if (!nodes) {
      nodes = new Map();
      const queue = [internals.root];
      for (let node = queue.pop(); node; node = queue.pop()) {
        if (node.content) nodes.set(node.content, node);
        for (const child of node.childNodes) queue.push(child);
      }
    }
    return nodes.get(content);
  };
  return { email, own, nodeOf };
}

/**
 * A mail inside a mail that is read into the body is a file of its own as well, after the
 * others: what is in the body of one message is not where a reader looks for a file.
 */
function listForwarded(email: Email, root: Node): void {
  const listed = new Set<unknown>(email.attachments.map((attachment) => attachment.content));
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    for (const child of node.childNodes.toReversed()) stack.push(child);
    if (node.contentType.parsed.value !== 'message/rfc822') continue;
    if (!node.content || listed.has(node.content)) continue;
    email.attachments.push({
      filename:
        node.contentDisposition.parsed.params.filename ??
        node.contentType.parsed.params.name ??
        null,
      mimeType: 'message/rfc822',
      disposition: null,
      content: node.content,
    } as Attachment);
  }
}

/** Every throw means the same to a caller: keep the raw message, show nothing of it. */
async function readable<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (cause) {
    if (cause instanceof UnreadableMail) throw cause;
    // postal-mime's limits (`EMAX…`), and running out of stack or string length.
    const { code } = cause as { code?: string };
    if (code?.startsWith('EMAX') || cause instanceof RangeError) {
      throw new MailTooComplex('the message is too complex to read', { cause });
    }
    throw new UnreadableMail('the message cannot be read', { cause });
  }
}

function toAddr(address: Address): Addr | null {
  const mailbox = visible(address.address ?? '');
  if (!mailbox.includes('@')) return null;
  const name = visible(address.name ?? '');
  return name ? { address: mailbox, name } : { address: mailbox };
}

const addresses = (list: Address[]): Addr[] =>
  list
    .flatMap((entry) => entry.group ?? [entry])
    .slice(0, MAX_ADDRESSES)
    .flatMap((a) => toAddr(a as Address) ?? []);

/** The ids of a `Message-ID`, `References` or `In-Reply-To` value, without brackets. */
function messageIds(value: string | undefined): string[] {
  if (!value) return [];
  let ids = [...value.matchAll(/<([^<>\s]+)>/g)].map((match) => match[1] as string);
  if (ids.length === 0 && /^[^<>\s]+$/.test(value.trim())) ids = [value.trim()];
  // Each once: a header may repeat one a thousand times.
  ids = [...new Set(ids.map(visible).filter(Boolean))];
  // The first id names the thread's root; the newest ones name what is answered.
  return ids.length > MAX_IDS ? [ids[0] as string, ...ids.slice(1 - MAX_IDS)] : ids;
}

/** The value of one parameter of a structured header, as written. */
function parameter(header: string, name: string): string | undefined {
  // The name first, its value once: an unfinished quote must not be read from each name.
  const opening = new RegExp(`;\\s*${name}\\s*=\\s*`, 'i').exec(header);
  if (!opening) return undefined;
  const value = header.slice(opening.index + opening[0].length);
  return value.startsWith('"')
    ? /^"((?:[^"\\]|\\.)*)"/.exec(value)?.[1]
    : /^[^;\s]+/.exec(value)?.[0];
}

/** postal-mime decodes each word of a name by itself, which breaks a cut character. */
function declaredName(attachment: Attachment, node: Node | undefined): string {
  const name = attachment.filename ?? '';
  if (!name.includes('\ufffd') || !node) return name;
  const raw =
    parameter(node.contentDisposition.value, 'filename') ??
    parameter(node.contentType.value, 'name');
  return raw ? decodeWords(mergeEncodedWords(raw)) : name;
}

/** At most `limit` bytes of UTF-8, never half a character. */
function clip(text: string, limit: number): string {
  const encoder = new TextEncoder();
  let used = 0;
  let kept = '';
  for (const character of text) {
    used += encoder.encode(character).length;
    if (used > limit) break;
    kept += character;
  }
  return kept;
}

function fileName(attachment: Attachment, node: Node | undefined): string {
  const base = visible(declaredName(attachment, node))
    .replace(INVISIBLE, '')
    .split(/[/\\]/)
    .at(-1)
    ?.replace(RESERVED_IN_NAMES, '_')
    // The lookbehind: without it a run of dots is read again from each of them.
    .replace(/^[.\s]+|(?<![.\s])[.\s]+$/g, '');
  if (!base) return DEFAULT_NAMES.get(attachment.mimeType) ?? 'attachment';
  if (new TextEncoder().encode(base).length <= MAX_NAME_BYTES) return base;
  const extension = /\.[^.]{1,16}$/.exec(base)?.[0] ?? '';
  return clip(base, MAX_NAME_BYTES - new TextEncoder().encode(extension).length) + extension;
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
  node: Node | undefined,
): Promise<AttachmentPart> {
  // The default `attachmentEncoding` hands out bytes, never a string.
  const bytes = new Uint8Array(attachment.content as ArrayBuffer);
  const contentId = visible(attachment.contentId ?? '').replace(/^<|>$/g, '') || null;
  const type = contentType(attachment);
  return {
    partId: String(index + 1),
    filename: fileName(attachment, node),
    contentType: type,
    size: bytes.byteLength,
    contentId,
    placed: false,
    sha256: await sha256(bytes),
  };
}

function date(value: string | undefined): Date | null {
  const parsed = new Date(value ?? '');
  const year = parsed.getUTCFullYear();
  return year >= 1970 && year <= 9999 ? parsed : null;
}

/** A multipart message that yields no part at all still shows what follows its headers. */
function lostBody(raw: Uint8Array, type: string): string {
  if (!/^\s*multipart\//i.test(type)) return '';
  const source = new TextDecoder().decode(raw.subarray(0, MAX_LOST_BODY));
  const blank = /\r?\n\r?\n/.exec(source);
  return blank ? source.slice(blank.index + blank[0].length) : '';
}

async function parse(raw: Uint8Array, trusted: string | undefined): Promise<ParsedMail> {
  const { email, own, nodeOf } = await read(raw);
  const values = (name: string): string[] =>
    email.headers.filter((h) => h.key === name).map((h) => h.value);
  const header = (name: string): string | undefined => values(name)[0];

  const html = own('html') ? body(email.html ?? '') : null;
  const shown = readShown(html);
  // A body too much to show is read as its words, which must then be those of the HTML: a
  // plain part may be shorter, or only say to view the message elsewhere.
  let text =
    html === null || (!shown.tooComplex && own('plain') && email.text?.trim())
      ? (email.text ?? '')
      : htmlToText(html) || (email.text ?? '');
  if (!text && html === null && email.attachments.length === 0) {
    text = lostBody(raw, header('content-type') ?? '');
  }

  /** The addresses of every header of a name, with cut words made whole when there are any. */
  const list = (name: string, parsed: Address[] | undefined): Addr[] => {
    const written = values(name);
    const merged = written.map(mergeEncodedWords);
    const changed = merged.some((value, i) => value !== written[i]);
    return addresses(changed ? merged.flatMap((value) => addressParser(value)) : (parsed ?? []));
  };
  const from = list('from', email.from ? [email.from] : []);
  // Verdicts speak about one sender; with several there is none they can be tied to.
  const senders = values('from').flatMap((value) => addressParser(value));
  const sender = values('from').length === 1 && senders.length === 1 && !senders[0]?.group;

  const subjects = values('subject');
  const used = subjects.find((value) => decodeWords(value) === email.subject) ?? subjects[0];
  const merged = used === undefined ? undefined : mergeEncodedWords(used);
  const subject = merged !== undefined && merged !== used ? decodeWords(merged) : email.subject;

  const listId = header('list-id');
  const parts = await Promise.all(email.attachments.map((a, i) => part(a, i, nodeOf(a.content))));
  const named = pictureLookup(parts);
  for (const source of shown.pictures) {
    const found = named(source);
    if (found) found.placed = true;
  }
  return {
    messageId: messageIds(header('message-id'))[0] ?? null,
    inReplyTo: messageIds(header('in-reply-to')),
    references: messageIds(header('references')),
    from: from[0] ?? null,
    replyTo: list('reply-to', email.replyTo),
    to: list('to', email.to),
    cc: list('cc', email.cc),
    bcc: list('bcc', email.bcc),
    subject: visible(subject ?? ''),
    date: date(email.date),
    dateText:
      visible(header('date') ?? '')
        .trim()
        .slice(0, 100) || null,
    text: body(text).slice(0, MAX_TEXT).toWellFormed(),
    html,
    tooComplex: shown.tooComplex,
    parts,
    listId: listId ? visible(/<([^<>]*)>/.exec(listId)?.[1] ?? listId) || null : null,
    listPost: visible(header('list-post') ?? '') || null,
    listUnsubscribe: header('list-unsubscribe') !== undefined,
    precedence: visible(header('precedence') ?? '').toLowerCase() || null,
    autoSubmitted: visible(header('auto-submitted')?.split(';')[0] ?? '').toLowerCase() || null,
    authResults: authVerdicts(
      header('authentication-results'),
      trusted,
      sender ? (from[0]?.address ?? null) : null,
    ),
  };
}

/**
 * @param opts.trustedAuthServId the receiving server whose `Authentication-Results` count.
 * @throws {UnreadableMail} when the bytes are not a message, one built to exhaust the
 * reader, or anything else that stops it being read.
 */
export async function parseMail(
  raw: Uint8Array,
  opts: { trustedAuthServId?: string } = {},
): Promise<ParsedMail> {
  return readable(() => parse(withoutLead(raw), opts.trustedAuthServId));
}

/** As much of a header block as is read when the rest of a message cannot be. */
const MAX_LONE_HEADERS = 64 * 1024;

/** What the header block alone says, to list a message whose body cannot be read. */
/** The headers alone: up to the first blank line, or the last whole line that fits. */
function headerBlock(raw: Uint8Array): Uint8Array {
  const start = withoutLead(raw).subarray(0, MAX_LONE_HEADERS);
  let end = start.indexOf(10);
  while (end >= 0) {
    const next = start.indexOf(10, end + 1);
    if (next < 0 || next - end === 1 || (next - end === 2 && start[end + 1] === 13)) break;
    end = next;
  }
  const block = new Uint8Array(end + 2);
  block.set(start.subarray(0, end + 1));
  block[end + 1] = 10;
  return block;
}

export async function parseHeaders(
  raw: Uint8Array,
  opts: { trustedAuthServId?: string } = {},
): Promise<ParsedMail> {
  return parseMail(headerBlock(raw), opts);
}

const LONGEST_LEAVING_URL = 2000;

/**
 * How a list says it can be left (RFC 2369): the first https address and the first mail
 * address it names, and whether the former may be posted to without a page (RFC 8058).
 */
export async function listLeaving(
  raw: Uint8Array,
): Promise<{ https: string | null; mailto: string | null; oneClick: boolean }> {
  const { email } = await read(headerBlock(raw));
  const value = (name: string) => email.headers.find((h) => h.key === name)?.value ?? '';
  const targets = Array.from(
    value('list-unsubscribe').matchAll(/<\s*([^<>\s]+)\s*>/g),
    (found) => found[1] as string,
  ).filter((target) => target.length <= LONGEST_LEAVING_URL);
  const https = targets.find((target) => /^https:\/\//i.test(target)) ?? null;
  return {
    https,
    mailto: targets.find((target) => /^mailto:/i.test(target)) ?? null,
    oneClick:
      https !== null && /^\s*List-Unsubscribe=One-Click\s*$/i.test(value('list-unsubscribe-post')),
  };
}

/** The decoded bytes of every attachment, by the `partId` `parseMail` gave it. */
export async function readParts(
  raw: Uint8Array,
): Promise<Map<string, { filename: string; contentType: string; bytes: Uint8Array }>> {
  return readable(async () => {
    const { email, nodeOf } = await read(withoutLead(raw));
    return new Map(
      email.attachments.map((attachment, i) => [
        String(i + 1),
        {
          filename: fileName(attachment, nodeOf(attachment.content)),
          contentType: contentType(attachment),
          bytes: new Uint8Array(attachment.content as ArrayBuffer),
        },
      ]),
    );
  });
}
