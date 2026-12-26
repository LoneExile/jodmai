/**
 * What a search asks for. Every word and phrase must be found, in any order and inside other
 * words, which is how Thai is found: it puts no spaces between its words.
 */

export type SearchQuery = {
  words: string[];
  from: string[];
  to: string[];
  subject: string[];
  label: string[];
  attachment: boolean;
  unread: boolean;
  /** Days, `yyyy-mm-dd`: received before the start of one, or from the start of one on. */
  before: string | null;
  after: string | null;
  /** Mail in Spam or Bin is looked at only when asked for. */
  in: 'mail' | 'spam' | 'bin' | 'anywhere';
};

const MOST_TERMS = 20;
const LONGEST_TERM = 200;

/** Soft hyphens and zero-width characters: mail puts them inside words, nobody types them. */
export const UNSEEN_CHARS = '\u00ad\u200b\u200c\u200d\u2060\ufeff';
const UNSEEN = new RegExp(`[${UNSEEN_CHARS}]`, 'g');

/** Curly quotes, which phones type and mail is full of, are the straight ones. */
export const CURLY = '\u2018\u2019\u201c\u201d';
export const STRAIGHT = `''""`;

/** Thai digits are the ones everybody types. */
export const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
export const DIGITS = '0123456789';

/** Text as it is searched, the mail and the query alike. */
export const searchable = (text: string): string =>
  text
    .normalize('NFC')
    .replace(UNSEEN, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    // Sara am written as its two signs, a tone mark between them or not.
    .replace(/\u0e4d([\u0e48-\u0e4b]?)\u0e32/g, '$1\u0e33')
    .replace(/[๐-๙]/g, (digit) => DIGITS[THAI_DIGITS.indexOf(digit)] as string);

/** A word, `name:value`, or either with quotes that may hold spaces and need not close. */
const TOKEN = /([a-z]+):(?=\s|$)|(?:([a-z]+):)?(?:"([^"]*)"?|([^\s"]+))/giu;

const PLACES: Record<string, SearchQuery['in']> = {
  spam: 'spam',
  junk: 'spam',
  bin: 'bin',
  trash: 'bin',
  anywhere: 'anywhere',
};

/** A day of the calendar written `yyyy-mm-dd`, else null. */
function day(value: string): string | null {
  // The database has no year 0.
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value) ? value : null;
}

/** Whether anything is asked at all: a place alone asks nothing. */
export const asks = (q: SearchQuery) =>
  [q.words, q.from, q.to, q.subject, q.label].some((list) => list.length > 0) ||
  q.attachment ||
  q.unread ||
  q.before !== null ||
  q.after !== null;

export function parseQuery(q: string): SearchQuery {
  const query: SearchQuery = {
    words: [],
    from: [],
    to: [],
    subject: [],
    label: [],
    attachment: false,
    unread: false,
    before: null,
    after: null,
    in: 'mail',
  };
  let terms = 0;
  for (const [, empty, name, quoted, bare] of searchable(q).matchAll(TOKEN)) {
    // An operator with nothing after it yet asks nothing.
    if (empty !== undefined) continue;
    const value = (quoted ?? bare ?? '').trim().slice(0, LONGEST_TERM);
    if (!value) continue;
    if (terms++ === MOST_TERMS) break;
    const operator = name?.toLowerCase();
    if (
      operator === 'from' ||
      operator === 'to' ||
      operator === 'subject' ||
      operator === 'label'
    ) {
      query[operator].push(value);
      continue;
    }
    if (operator === 'has' && value.toLowerCase() === 'attachment') {
      query.attachment = true;
      continue;
    }
    if (operator === 'is' && value.toLowerCase() === 'unread') {
      query.unread = true;
      continue;
    }
    if ((operator === 'before' || operator === 'after') && day(value)) {
      query[operator] = value;
      continue;
    }
    const place = operator === 'in' && PLACES[value.toLowerCase()];
    if (place) {
      query.in = place;
      continue;
    }
    query.words.push(name ? `${name}:${value}` : value);
  }
  return query;
}
