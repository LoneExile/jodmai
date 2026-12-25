/**
 * No parser may take clearly more than linear time, whatever a mail holds. Every entry
 * point reads inputs made of one fragment repeated, growing 2, 4 and 8 times.
 */
import { addressKey, parseAddress } from '@jodmai/core/address';
import { defuse, forwarded } from '@jodmai/core/defuse';
import { htmlToText } from '@jodmai/core/html-text';
import { unspacedBreaker } from '@jodmai/core/line-breaks';
import { splitMbox } from '@jodmai/core/mbox';
import { parseMail, readParts } from '@jodmai/core/mime';
import { splitText, visibleText } from '@jodmai/core/quote';
import { buildReply, fitReferences, quoteForReply } from '@jodmai/core/reply';
import {
  hasFailed,
  impersonationSigns,
  isAuthentic,
  nameKeys,
  senderCategory,
} from '@jodmai/core/sender';
import { readShown } from '@jodmai/core/shown';
import { normalizeSubject, replySubject } from '@jodmai/core/subject';
import { adopts, answeredAmong, membersOf, newcomers, type ThreadMail } from '@jodmai/core/thread';
import { findCodes, timeCritical } from '@jodmai/core/time-critical';
import { describe, expect, it } from 'vitest';

/** Characters and short sequences that steer parsers, alone and as openers without an end. */
const FRAGMENTS = [
  ...[' ', '.', ',', ';', ':', '=', '<', '>', '"', "'", '\\', '(', ')', '[', ']', '@', '-', '_'],
  ...['*', '&', '#', '%', '/', '!', '|', '?', '\t', 'a', 'é', 'ก', '\u202e', '\u200b', '\0'],
  // Marks without end on one letter, and what hides between letters.
  ...['\u0301', '\u0e48', '\u034f', '🌸'],
  ...['. ', 'a ', 'a.', '--', '\r', '\n', '\r\n\r\n', '&#', '&amp', '=?', '?=', '=2E', 'x='],
  ...['=?utf-8?q?a?= ', '=?utf-8?b?', 'a@', '@ก.', 'xn--', '<a@b>', '<a@b> ', '; a=', ';name="'],
  ...[
    'filename*0=',
    ';filename*0*=',
    ' (',
    '"\\',
    '<a>',
    '<i>a</i> ',
    '<1',
    '<!--',
    '<br>',
    '<!---->',
  ],
  ...['<pre>\n', '</', '<svg>', '<head>', '<template>', 'cid:', 'http://', '> ', '>From ', 'From '],
  ...['smtp.mailfrom=', 'dkim=pass header.d=', 'spf=pass ', '\n ', '\n\n', 'On x wrote:\n'],
  // Many different letters: what punycode and word tables slow down on.
  Array.from({ length: 500 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join(''),
];

const BASE = 32 * 1024;
const FACTORS = [1, 2, 4, 8];
/** A single run over this is too slow at these sizes, whatever the growth. */
const TOO_SLOW = 750;

type Entry = {
  /** Turns the repeated fragment into an argument of the entry point. */
  build(filler: string): unknown;
  run(input: never): unknown;
};

const threadMail = (from: string, recipients: string[]): ThreadMail => ({
  key: from,
  receivedAt: new Date(0),
  ids: ['a'],
  cites: ['b'],
  from,
  recipients,
  own: false,
  mine: false,
  failed: false,
});

const encoder = new TextEncoder();
const trusted = 'mx.cloudflare.net';
const mail = (text: string) => encoder.encode(text);
const read = async (raw: Uint8Array) => {
  await parseMail(raw, { trustedAuthServId: trusted });
};
/** A header value may not hold a bare line end: each one becomes a folded line. */
const folded = (value: string) => value.replace(/\r?\n|\r/g, '\r\n ');

// Text follows every run: a pattern anchored at the end is retried from each place in one.
const header = (name: string, before = '', after = ''): Entry => ({
  build: (filler) => mail(`${name}: ${before}a${folded(filler)}z${after}\r\n\r\nbody\r\n`),
  run: read,
});
const body = (headers: string, before = '', after = ''): Entry => ({
  build: (filler) => mail(`From: a@example.com\r\n${headers}\r\n\r\n${before}a${filler}z${after}`),
  run: read,
});
const mixed = 'Content-Type: multipart/mixed; boundary="m"';
const attachmentName = (before: string, after: string): Entry => ({
  build: (filler) =>
    mail(
      `${mixed}\r\n\r\n--m\r\nContent-Type: text/plain\r\n\r\nx\r\n--m\r\n` +
        `Content-Disposition: attachment; filename=${before}a${folded(filler)}z${after}\r\n\r\nx\r\n--m--\r\n`,
    ),
  run: async (raw: Uint8Array) => {
    await readParts(raw);
  },
});

async function* chunked(bytes: Uint8Array) {
  for (let at = 0; at < bytes.length; at += 4096) yield bytes.subarray(at, at + 4096);
}

const ENTRIES: Record<string, Entry> = {
  'a reply to a hostile subject': {
    build: (filler) => filler,
    run: (s: string) => replySubject(s),
  },
  'a reply to a subject of tags and marks': {
    build: (filler) => `[a] Re: ${filler.replace(/\n|$/g, '[b] Re: ')}`,
    run: (s: string) => replySubject(s),
  },
  'a reply to a hostile List-Post': {
    build: (filler) => `<mailto:${filler}`,
    run: (listPost: string) =>
      buildReply({
        target: {
          wireId: null,
          references: [],
          from: null,
          replyTo: [],
          to: [],
          cc: [],
          bcc: [],
          subject: '',
          direction: 'in',
          deliveredTo: null,
          listPost,
        },
        me: new Set(),
        sendable: new Set(),
        fallbackFrom: 'a@example.com',
        mode: 'all',
      }),
  },
  'the references of a reply': {
    build: (filler) => `${filler}@x`,
    run: (ids: string) => fitReferences(ids.split(/(?=@)|\s/)),
  },
  quoteForReply: {
    build: (filler) => filler,
    run: (text: string) => quoteForReply({ at: new Date(0), name: text.slice(0, 500), text }),
  },
  'findCodes among code words': {
    build: (filler) => `code ${filler} 123456 verify ${filler}`,
    run: (text: string) => findCodes('Your code', text),
  },
  timeCritical: {
    build: (filler) => filler,
    run: (text: string) =>
      timeCritical({ subject: text.slice(0, 4096), text, listId: null, listUnsubscribe: false }),
  },
  'the whole message': { build: (filler) => mail(filler), run: read },
  'the Subject header': header('Subject'),
  'the From header': header('From'),
  'a quoted From name': header('From', '"', '" <a@example.com>'),
  'the To header': header('To'),
  'the References header': header('References'),
  'the Message-ID header': header('Message-ID'),
  'the Date header': header('Date'),
  'the Authentication-Results header': header('Authentication-Results', `${trusted}; `),
  'a domain in Authentication-Results': header(
    'Authentication-Results',
    `${trusted}; spf=pass smtp.mailfrom=a@x`,
  ),
  'the List-Id header': header('List-Id'),
  'a Content-Type parameter': header('Content-Type', 'text/plain; charset='),
  'many headers': {
    build: (filler) => mail(`${filler.replace(/\n|$/g, '\nX: ')}\n\nx`),
    run: read,
  },
  'an attachment name': attachmentName('', ''),
  'a quoted attachment name': attachmentName('"a', 'b"'),
  'a cut attachment name': attachmentName('"=?utf-8?q?=E0?=', '"'),
  'a plain body': body('Content-Type: text/plain'),
  'an HTML body': body('Content-Type: text/html'),
  'a quoted-printable body': body('Content-Transfer-Encoding: quoted-printable'),
  'a base64 body': body('Content-Transfer-Encoding: base64'),
  'a flowed body': body('Content-Type: text/plain; format=flowed; delsp=yes'),
  'the lines between boundaries': body(mixed, '--m\r\n\r\n', '\r\n--m--\r\n'),
  'a multipart that never opens': body(mixed),
  htmlToText: { build: (filler) => `a${filler}z`, run: (html: string) => htmlToText(html) },
  forwarded: {
    build: (filler) => `<body style="x">a${filler}z`,
    run: (html: string) => forwarded(html, false),
  },
  'forwarded, of a suspicious one': {
    build: (filler) => `<img src="${filler}"><p ${filler}>x</p>`,
    run: (html: string) => forwarded(html, true),
  },
  readShown: {
    build: (filler) => `a${filler}z`,
    run: (html: string) => readShown(html),
  },
  'readShown of attributes': {
    build: (filler) => `<p ${filler}>x</p>`,
    run: (html: string) => readShown(html),
  },
  unspacedBreaker: {
    build: (filler) => `a${filler}z`,
    run: (text: string) => unspacedBreaker()(text),
  },
  'htmlToText in preformatted text': {
    build: (filler) => `<pre>a${filler}z</pre>`,
    run: (html: string) => htmlToText(html),
  },
  'htmlToText in an attribute': {
    build: (filler) => `<a title="${filler}">x</a>`,
    run: (html: string) => htmlToText(html),
  },
  defuse: { build: (filler) => `a${filler}z`, run: (html: string) => defuse(html) },
  'defuse in a link': {
    build: (filler) => `<a href="${filler}">${filler}</a>`,
    run: (html: string) => defuse(html),
  },
  'defuse in a style sheet': {
    build: (filler) => `<style>${filler}</style>`,
    run: (html: string) => defuse(html),
  },
  addressKey: { build: (filler) => `a${filler}z`, run: (text: string) => addressKey(text) },
  nameKeys: { build: (filler) => `a${filler}z`, run: (name: string) => nameKeys(name) },
  'addressKey of a domain': {
    build: (filler) => `a@${filler}z`,
    run: (text: string) => addressKey(text),
  },
  parseAddress: { build: (filler) => `a${filler}z`, run: (text: string) => parseAddress(text) },
  'parseAddress in brackets': {
    build: (filler) => `x <${filler}z@example.com>`,
    run: (text: string) => parseAddress(text),
  },
  normalizeSubject: {
    build: (filler) => `Re: a${filler}z`,
    run: (subject: string) => normalizeSubject(subject),
  },
  'splitText and visibleText': {
    build: (filler) => `a\n${filler}z`,
    run: (text: string) => visibleText(text, splitText(text, 'Re: x')),
  },
  impersonationSigns: {
    build: (filler) => ({ from: { address: `a@a${filler}z.example`, name: `a${filler}z` } }),
    run: (from: never) => impersonationSigns(from),
  },
  'the sender checks': {
    build: (filler) => ({
      from: { address: `a${filler}z@b.example` },
      auth: { spf: 'pass', dkim: 'fail', dmarc: 'none', spfDomain: `a${filler}z` },
    }),
    run: (input: { from: { address: string }; auth: never }) => {
      isAuthentic(input.auth, input.from.address);
      hasFailed(input.auth, input.from.address);
      senderCategory({
        known: false,
        override: null,
        inThreadHeWrote: false,
        mail: input as never,
      });
    },
  },
  // Many mails in one thread, each bringing in the next.
  membersOf: {
    build: (filler) =>
      Array.from({ length: Math.ceil(filler.length / 16) }, (_, i) => ({
        ...threadMail(`p${i}@x.example`, [`p${i + 1}@x.example`]),
        key: String(i),
      })),
    run: (mails: ThreadMail[]) => membersOf(mails, mails[0] as ThreadMail),
  },
  // And every mail on a side of its own.
  newcomers: {
    build: (filler) =>
      Array.from({ length: Math.ceil(filler.length / 16) }, (_, i) => ({
        ...threadMail(`p${i}@x.example`, [`p${i + 1}@x.example`]),
        key: String(i),
      })),
    run: (mails: ThreadMail[]) =>
      newcomers(
        mails,
        mails[0] as ThreadMail,
        mails.map((mail) => [mail]),
        () => false,
      ),
  },
  'answeredAmong and adopts': {
    build: (filler) => threadMail(`a${filler}z@b.example`, filler.split('')),
    run: (mail: ThreadMail) => {
      answeredAmong(mail, [mail, threadMail('c@example.com', mail.recipients)], {
        isOwner: () => false,
        isKnown: () => false,
      });
      adopts(mail, mail);
    },
  },
  splitMbox: {
    build: (filler) => mail(`From x\n${filler}`),
    run: async (raw: Uint8Array) => {
      for await (const message of splitMbox(chunked(raw))) message.at(0);
    },
  },
};

const repeated = (fragment: string, size: number) =>
  fragment.repeat(Math.ceil(size / fragment.length));

async function time(entry: Entry, input: unknown): Promise<number> {
  const started = performance.now();
  try {
    await entry.run(input as never);
  } catch {
    // A refusal is an answer; how long it took still counts.
  }
  return performance.now() - started;
}

/** Null when the times grow about as the input does, else what was measured. */
async function faster(entry: Entry, fragment: string, tries: number): Promise<string | null> {
  const times: number[] = [];
  for (const factor of FACTORS) {
    const input = entry.build(repeated(fragment, BASE * factor));
    let best = await time(entry, input);
    for (let i = 1; i < tries && best < TOO_SLOW; i++) {
      best = Math.min(best, await time(entry, input));
    }
    times.push(best);
    if (best >= TOO_SLOW) break;
  }
  const last = times.at(-1) as number;
  // Linear gives 8 at the end, quadratic 64. Short runs are mostly noise.
  const grew =
    times.length < FACTORS.length || (last > 100 && last > 24 * Math.max(times[0] as number, 2));
  return grew
    ? `${JSON.stringify(fragment)}: ${times.map((t) => `${Math.round(t)} ms`).join(', ')}`
    : null;
}

describe('every parser entry point takes about linear time', () => {
  it.each(Object.keys(ENTRIES))('%s', { timeout: 600_000 }, async (name) => {
    const entry = ENTRIES[name] as Entry;
    const slow: string[] = [];
    for (const fragment of FRAGMENTS) {
      // Measured again before it is believed: another process may have had the machine.
      if ((await faster(entry, fragment, 1)) === null) continue;
      const found = await faster(entry, fragment, 3);
      if (found) slow.push(found);
      // One or two show the fault; the rest would only take long.
      if (slow.length === 3) break;
    }
    expect(slow).toEqual([]);
  });
});
