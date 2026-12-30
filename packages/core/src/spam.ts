/**
 * A spam score of our own: the words the owner has taught, and a few signs. Everything here is
 * the sender's to write, so every input is cut to size first, and no pattern can run long.
 */
import { alignedPass } from './sender.ts';
import type { AuthVerdicts } from './types.ts';

/** This many points and a mail counts as spam. No single fault of its headers is worth them. */
export const SPAM_AT = 3;
/** Words say nothing until this many mails of each kind were taught. */
export const MIN_TAUGHT = 30;

const MAX_TEXT = 20_000;
/** Text is split a piece at a time: what finds the words slows badly on one long string. */
const PIECE = 1_000;
const MAX_WORDS = 400;
const MAX_LINKS = 20;
const MAX_HTML = 200_000;
const MAX_HEAD = 64 * 1024;
/** Only the words that say most are weighed. */
const MAX_DECIDING = 150;
const NUMBER = /^[\p{N}.,:]+$/u;
/** The kinds of word that are not words of the text. */
const PREFIXED = /^(from|link|file):/;

export type HeaderField = { name: string; value: string };

/** The header fields from the top, names in lower case; as many as fit in the first 64 KB. */
export function headerFields(raw: Uint8Array): HeaderField[] {
  const head = new TextDecoder('latin1').decode(raw.subarray(0, MAX_HEAD)).trimStart();
  const end = head.search(/\r?\n\r?\n/);
  return (end < 0 ? head : head.slice(0, end)).split(/\r?\n(?![ \t])/).flatMap((line) => {
    const colon = line.indexOf(':');
    if (colon <= 0) return [];
    const name = line.slice(0, colon).trimEnd().toLowerCase();
    return [{ name, value: line.slice(colon + 1).trim() }];
  });
}

/**
 * The sender's own server called it junk. Anybody can write this line, and it only ever counts
 * against whoever did.
 */
export const markedByItsServer = (fields: HeaderField[]): boolean =>
  fields.some(
    ({ name, value }) =>
      (name === 'x-spam-flag' || name === 'x-spam-status') && /^yes\b/i.test(value),
  );

/** The hosts an HTML mail links to. */
export function linkDomains(html: string | null): string[] {
  const found = new Set<string>();
  const links = /href\s*=\s*(?:["']\s*)?https?:\/\/([^\s"'<>/?#\\]{1,253})/gi;
  for (const [, host = ''] of (html ?? '').slice(0, MAX_HTML).matchAll(links)) {
    const name = host.slice(host.lastIndexOf('@') + 1);
    const domain = (name.split(':')[0] ?? '').toLowerCase();
    if (domain) found.add(domain);
    if (found.size === MAX_LINKS) break;
  }
  return [...found];
}

export type Worded = {
  subject: string;
  text: string;
  /** The domain it came from. */
  sender: string | null;
  links?: string[];
  /** The content types of its files. */
  files?: string[];
};

/**
 * The words of a mail, each once, Thai split between its words.
 *
 * @param until the time, in milliseconds, after which it gives up with an error
 */
export function spamWords(mail: Worded, until = Number.POSITIVE_INFINITY): string[] {
  const words = new Set<string>();
  const segmenter = new Intl.Segmenter('th', { granularity: 'word' });
  const text = `${mail.subject}\n${mail.text.slice(0, MAX_TEXT)}`
    .slice(0, MAX_TEXT)
    .normalize('NFKC')
    // NFKC takes Thai sara am apart into two signs, and the dictionary that finds where words
    // end only knows it whole.
    .replaceAll('\u0e4d\u0e32', '\u0e33')
    .toLowerCase();
  for (let at = 0; at < text.length && words.size < MAX_WORDS; ) {
    if (Date.now() > until) throw new Error('the spam filter ran out of time');
    let end = Math.min(at + PIECE, text.length);
    const space = end < text.length ? text.lastIndexOf(' ', end) : -1;
    if (space > at) end = space;
    for (const { segment, isWordLike } of segmenter.segment(text.slice(at, end))) {
      if (!isWordLike || segment.length < 2 || segment.length > 30 || NUMBER.test(segment))
        continue;
      // Only the mail's own sender, links and files may say where it is from and what it holds.
      if (PREFIXED.test(segment)) continue;
      words.add(segment);
      if (words.size === MAX_WORDS) break;
    }
    at = end;
  }
  if (mail.sender) words.add(`from:${mail.sender}`);
  for (const domain of (mail.links ?? []).slice(0, MAX_LINKS)) words.add(`link:${domain}`);
  for (const type of (mail.files ?? []).slice(0, MAX_LINKS)) words.add(`file:${type}`);
  return [...words];
}

/** In how many mails of each kind a word was. */
export type Counts = { spam: number; good: number };
export type WordVerdict = { probability: number; telling: string[] };

/** The chance that chi-squared with an even number of degrees of freedom is at least `x`. */
function chiSquared(x: number, degrees: number): number {
  const half = x / 2;
  let term = Math.exp(-half);
  let sum = term;
  for (let i = 1; i < degrees / 2; i++) {
    term *= half / i;
    sum += term;
  }
  return Math.min(sum, 1);
}

/**
 * How much the words read like the owner's spam, from 0 to 1 (Robinson's combining of the
 * chances of the words, by Fisher's method). Null while too little was taught.
 */
export function wordVerdict(
  words: string[],
  counted: (word: string) => Counts | undefined,
  taught: Counts,
): WordVerdict | null {
  if (taught.spam < MIN_TAUGHT || taught.good < MIN_TAUGHT) return null;
  const deciding = words
    .flatMap((word) => {
      const seen = counted(word);
      const mails = seen ? seen.spam + seen.good : 0;
      if (!seen || mails === 0) return [];
      const spam = Math.min(seen.spam / taught.spam, 1);
      const good = Math.min(seen.good / taught.good, 1);
      // A word seen seldom stays near even.
      const chance = (0.5 + mails * (spam / (spam + good))) / (1 + mails);
      return Math.abs(chance - 0.5) < 0.1 ? [] : [{ word, chance }];
    })
    .sort((a, b) => Math.abs(b.chance - 0.5) - Math.abs(a.chance - 0.5))
    .slice(0, MAX_DECIDING);
  if (deciding.length === 0) return { probability: 0.5, telling: [] };
  const evidence = (of: (chance: number) => number) =>
    1 -
    chiSquared(
      -2 * deciding.reduce((sum, one) => sum + Math.log(of(one.chance)), 0),
      2 * deciding.length,
    );
  const probability = (evidence((c) => 1 - c) - evidence((c) => c) + 1) / 2;
  const telling = deciding
    .filter((one) => one.chance > 0.5 && !PREFIXED.test(one.word))
    .slice(0, 3)
    .map((one) => one.word);
  return { probability, telling };
}

export type Signs = {
  words: WordVerdict | null;
  /** What our receiving side wrote; null when that cannot be told from what the sender wrote. */
  checks: { auth: AuthVerdicts; address: string | null; score: number | null } | null;
  /** It passes itself off: as this domain when known, else as somebody else. */
  poses: string | boolean;
  markedByItsServer: boolean;
};

export type Scored = { points: number; reasons: string[] };

/** The points of a mail, and in plain words why it has them. */
export function spamPoints({ words, checks, poses, markedByItsServer }: Signs): Scored {
  const reasons: string[] = [];
  let points = 0;
  const add = (worth: number, reason: string) => {
    points += worth;
    reasons.push(reason);
  };
  if (words && words.probability >= 0.9) {
    const like = 'Reads like mail you marked as spam';
    add(
      words.probability >= 0.99 ? 3 : 2,
      words.telling.length > 0 ? `${like}: ${words.telling.join(', ')}.` : `${like}.`,
    );
  }
  if (checks) {
    const { auth, address, score } = checks;
    // A failed DMARC check is a failed match too: one fault, counted once.
    if (auth.dmarc === 'fail') add(2, 'The sender could not be verified.');
    else if (
      auth.dmarc !== 'pass' &&
      (auth.spf !== 'unknown' || auth.dkim !== 'unknown') &&
      address !== null &&
      !alignedPass(auth, address)
    ) {
      add(1, 'The sending server does not match the address.');
    }
    if (score !== null && score >= 3) add(2, `Cloudflare scored it ${score} of 5.`);
  }
  if (poses) {
    add(2, typeof poses === 'string' ? `Pretends to be ${poses}.` : 'Pretends to be someone else.');
  }
  if (markedByItsServer) add(1, 'Its own server marked it as junk.');
  return { points, reasons };
}
