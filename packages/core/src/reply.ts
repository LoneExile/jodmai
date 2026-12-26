/**
 * What a reply or a forward starts out as. Everything comes from the message answered and from
 * which addresses are the owner's; who it goes to is decided here and shown before it is sent.
 */

import { addressKey, parseAddress, untagged } from './address.ts';
import { splitText } from './quote.ts';
import { forwardSubject, replySubject } from './subject.ts';
import type { Addr } from './types.ts';

export type ReplyTarget = {
  /** The message's `Message-ID` as the world knows it. */
  wireId: string | null;
  references: string[];
  from: Addr | null;
  replyTo: Addr[];
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  subject: string;
  direction: 'in' | 'out';
  /** The envelope recipient: the address of his that received it. */
  deliveredTo: string | null;
  /** The `List-Post` header as written. */
  listPost: string | null;
};

export type ReplyMode = 'all' | 'sender' | 'forward';

export type ReplyInput = {
  target: ReplyTarget;
  /** Every address of the owner, as comparison keys. */
  me: ReadonlySet<string>;
  /** Those he can send from, as comparison keys. */
  sendable: ReadonlySet<string>;
  fallbackFrom: string;
  mode: ReplyMode;
};

export type ReplyDraft = {
  from: string;
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  subject: string;
  inReplyTo: string | null;
  references: string[];
};

/** A set holds an address, or the mailbox it is a tag of. */
function holds(set: ReadonlySet<string>, address: string): boolean {
  const key = addressKey(address);
  return set.has(key) || set.has(untagged(key));
}

/** The first of the addresses a mail went to that he can send from: where he was written to. */
export const heldAddress = (
  candidates: (string | null | undefined)[],
  sendable: ReadonlySet<string>,
): string | undefined =>
  candidates.find((address): address is string => !!address && holds(sendable, address));

/** Where a list takes its posts; `NO` and anything but a mailbox is no such place. */
export function postAddress(header: string): Addr | null {
  const address = /<\s*mailto:([^>?\s]{1,320})/i.exec(header)?.[1];
  if (!address) return null;
  try {
    return parseAddress(decodeURIComponent(address));
  } catch {
    return null;
  }
}

function recipients({ target, me, mode }: ReplyInput): [Addr[], Addr[], Addr[]] {
  const mine = (one: Addr) => holds(me, one.address);
  const others = (list: Addr[]) => list.filter((one) => !mine(one));
  if (target.direction === 'out') {
    // With nobody in To, "the sender only" has nobody: then as for everyone.
    const all = mode === 'all' || others(target.to).length === 0;
    const lists: [Addr[], Addr[], Addr[]] = [
      target.to,
      all ? target.cc : [],
      all ? target.bcc : [],
    ];
    // A note to himself has only himself to go to.
    return lists.some((list) => others(list).length > 0)
      ? [others(lists[0]), others(lists[1]), others(lists[2])]
      : lists;
  }
  const author = target.from ? [target.from] : [];
  const post = target.listPost ? postAddress(target.listPost) : null;
  if (post && mode === 'all') return [[post], [], []];
  const listed = (one: Addr) => !!post && addressKey(one.address) === addressKey(post.address);
  // A list often names itself in Reply-To, so "the author only" of a list mail is its From;
  // but one that writes itself in From leaves the author in Reply-To, beside itself.
  const answer = author.some(listed)
    ? target.replyTo.filter((one) => !listed(one))
    : target.replyTo.length > 0 && !(post && author.length > 0)
      ? target.replyTo
      : author;
  // Blind-copied (or reached some other way): the others do not learn of him from his answer.
  const named = mode === 'all' && [...target.to, ...target.cc].some(mine);
  const to = named ? [...answer, ...target.to] : answer;
  const cc = named ? target.cc : [];
  if (others(to).length === 0 && others(cc).length === 0) return [answer, [], []];
  return [others(to), others(cc), []];
}

export function buildReply(input: ReplyInput): ReplyDraft {
  const { target, sendable, fallbackFrom, mode } = input;
  const own = target.direction === 'out';
  const candidates = own
    ? [target.from?.address]
    : [target.deliveredTo, ...[...target.to, ...target.cc].map((one) => one.address)];
  const from = heldAddress(candidates, sendable) ?? fallbackFrom;
  if (mode === 'forward') {
    const subject = forwardSubject(target.subject);
    return { from, to: [], cc: [], bcc: [], subject, inReplyTo: null, references: [] };
  }
  const seen = new Set<string>();
  const once = (list: Addr[]) =>
    list.filter((one) => {
      const key = addressKey(one.address);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const [to, cc, bcc] = recipients(input).map(once) as [Addr[], Addr[], Addr[]];
  const answered = target.wireId ? fitReferences([target.wireId])[0] : undefined;
  return {
    from,
    to,
    cc,
    bcc,
    subject: replySubject(target.subject),
    inReplyTo: answered ?? null,
    references: fitReferences(answered ? [...target.references, answered] : target.references),
  };
}

/** What can stand between `<` and `>` in a header: printable ASCII but spaces and brackets. */
const MESSAGE_ID = /^[!-;=?-~]+$/;

/**
 * The ids a `References` header of at most `maxBytes` carries: the first, which names the
 * conversation's root, and the newest, which name what is answered.
 */
export function fitReferences(ids: string[], maxBytes = 2000): string[] {
  const usable = [...new Set(ids)].filter((id) => MESSAGE_ID.test(id));
  // Each takes its brackets and the space before it, which the first does without.
  let room = maxBytes + 1;
  const fits = (id: string) => {
    if (id.length + 3 > room) return false;
    room -= id.length + 3;
    return true;
  };
  let at = usable.length - 1;
  while (at >= 0 && !fits(usable[at] as string)) at--;
  if (at < 0) return [];
  const newest = [usable[at] as string];
  const root = at > 0 && fits(usable[0] as string) ? (usable[0] as string) : undefined;
  for (let i = at - 1; i >= (root === undefined ? 0 : 1) && fits(usable[i] as string); i--) {
    newest.push(usable[i] as string);
  }
  if (root !== undefined) newest.push(root);
  return newest.reverse();
}

/** More of an original than this is left to the original itself. */
const MOST_QUOTED = 50_000;

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const escapeHtml = (value: string) => value.replace(/[&<>"]/g, (c) => ENTITIES[c] as string);

/** `Tue, 22 Dec 2026 at 09:05`, built from parts: the joining words differ between runtimes. */
function when(at: Date, timeZone: string | undefined): string {
  const format = (zone: string) =>
    new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: zone,
    }).formatToParts(at);
  let parts: Intl.DateTimeFormatPart[] | undefined;
  try {
    if (timeZone) parts = format(timeZone);
  } catch {
    // No such zone: the time is said in UTC.
  }
  const zone = parts ? '' : ' UTC';
  const said = Object.fromEntries((parts ?? format('UTC')).map((part) => [part.type, part.value]));
  return `${said.weekday}, ${said.day} ${said.month} ${said.year} at ${said.hour}:${said.minute}${zone}`;
}

/** The original under an answer, as text and as HTML. */
export function quoteForReply(q: {
  at: Date;
  name: string;
  text: string;
  /** His time zone; without one the time is written in UTC, and says so. */
  timeZone?: string;
}): { text: string; html: string } {
  const name = q.name.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const opening = `On ${when(q.at, q.timeZone)}, ${name} wrote:`;
  let body = q.text.replace(/\r\n?/g, '\n').trimEnd();
  if (body.length > MOST_QUOTED) {
    const cut = /[\ud800-\udbff]/.test(body[MOST_QUOTED - 1] as string) ? 1 : 0;
    body = `${body.slice(0, MOST_QUOTED - cut)}…`;
  }
  const lines = body.split('\n');
  return {
    text: [
      opening,
      ...lines.map((line) => (line.startsWith('>') ? `>${line}` : line ? `> ${line}` : '>')),
    ].join('\n'),
    html: `<p>${escapeHtml(opening)}</p>\n<blockquote>${lines.map(escapeHtml).join('<br>\n')}</blockquote>`,
  };
}

/**
 * The text with the signature of one address in place of another's: `-- ` and the lines under
 * it. A signature he has changed by hand is his words and stays. With none before, the new one
 * goes under what he wrote, above what is quoted, where `add` says a signature belongs.
 */
export function resign(text: string, old: string, next: string, add: boolean): string {
  const block = (signature: string) => `-- \n${signature}`;
  if (old) {
    if (!text.includes(block(old))) return text;
    if (next) return text.replace(block(old), () => block(next));
    return text.replace(`\n\n${block(old)}`, '').replace(block(old), '');
  }
  if (!next || !add) return text;
  const at = splitText(text).quoteStart ?? text.length;
  const own = text.slice(0, at).replace(/\n+$/, '');
  const under = text.slice(at);
  return `${own}\n\n${block(next)}${under && `\n\n${under}`}`;
}
