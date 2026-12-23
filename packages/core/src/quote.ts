/**
 * Where the quoted original and the signature of a plain text begin. Used to trim what is
 * shown, never what is stored. Folding too little is untidy, folding too much hides mail:
 * doubt means "not a quote", and what is forwarded is never folded.
 */
import { isForward, isReply } from './subject.ts';

export type TextSplit = { quoteStart: number | null; signatureStart: number | null };

/** Longer lines are never a mark of any kind. */
const MAX_MARK = 500;
const ORIGINAL = /^-{2,}\s*(original message|ข้อความเดิม)\s*-{2,}\s*$/i;
/** What follows one of these is being sent on: it is the message, not its history. */
const FORWARD =
  /^(-{2,}\s*(forwarded message|ข้อความที่ส่งต่อ)\s*-{2,}|(begin forwarded message|เริ่มข้อความที่ส่งต่อ)\s*:)\s*$/i;
const RULE = /^_{20,}\s*$/;
const HEADER = {
  from: /^\*?(from|จาก)\*?\s*:/i,
  date: /^\*?(sent|date|ส่ง|ส่งเมื่อ|วันที่)\*?\s*:/i,
  to: /^\*?(to|ถึง)\*?\s*:/i,
  subject: /^\*?(subject|เรื่อง|หัวเรื่อง)\*?\s*:/i,
};
const ATTRIBUTION = /(wrote|เขียนว่า|เขียน)\s*:\s*$/i;
/** How a mail program begins an attribution; Thai is written without the space. */
const ATTRIBUTION_OPENING = /^(on\s|เมื่อ|ใน\s|ในวัน)/i;
const ADDRESS = /<[^<>\s]+@[^<>\s]+>/;
const DIGIT = /\d/;

type Line = { text: string; start: number };

function lines(text: string): Line[] {
  let start = 0;
  return text.split('\n').map((line) => {
    const found = { text: line.endsWith('\r') ? line.slice(0, -1) : line, start };
    start += line.length + 1;
    return found;
  });
}

const is = (pattern: RegExp, line: Line | undefined) =>
  line !== undefined && line.text.length <= MAX_MARK && pattern.test(line.text);

/**
 * The first line, before `end`, of an "Original Message" mark or of a copied header block.
 * Neither counts on its own words: a mark has a From line under it, and a block names a
 * recipient or an address, which a memo with the same labels does not.
 */
function headerQuote(all: Line[], end: number): number {
  for (let i = 0; i < end; i++) {
    if (is(ORIGINAL, all[i]) && all.slice(i + 1, i + 4).some((l) => is(HEADER.from, l))) return i;
    if (!is(HEADER.from, all[i])) continue;
    const next = all.slice(i + 1, i + 6);
    const has = (pattern: RegExp) => next.some((l) => is(pattern, l));
    if (has(HEADER.date) && has(HEADER.subject) && (has(HEADER.to) || is(ADDRESS, all[i]))) {
      return i > 0 && is(RULE, all[i - 1]) ? i - 1 : i;
    }
  }
  return -1;
}

const quoted = (line: Line) => line.text.startsWith('>');
const blank = (line: Line) => line.text.trim() === '';

/** The first line of a `>` block that ends the given lines, with its attribution. */
function trailingQuote(all: Line[], end: number): number {
  let i = end;
  let first = -1;
  while (i > 0 && (quoted(all[i - 1] as Line) || blank(all[i - 1] as Line))) {
    i--;
    if (quoted(all[i] as Line)) first = i;
  }
  return first < 0 ? -1 : attribution(all, i - 1);
}

/**
 * The line where a mail program's attribution ending at `last` begins, or -1: it names an
 * address, or opens as one and holds a date. Anything less may be the sender's own words.
 */
function attribution(all: Line[], last: number): number {
  if (!is(ATTRIBUTION, all[last])) return -1;
  // "On … <…>" may stand on the line before "wrote:".
  const wrapped = !is(ATTRIBUTION_OPENING, all[last]) && is(ATTRIBUTION_OPENING, all[last - 1]);
  const first = wrapped ? last - 1 : last;
  const holds = (pattern: RegExp) => is(pattern, all[first]) || is(pattern, all[last]);
  return holds(ADDRESS) || (is(ATTRIBUTION_OPENING, all[first]) && holds(DIGIT)) ? first : -1;
}

const WHOLE: TextSplit = { quoteStart: null, signatureStart: null };

/** @param subject of the message, which may say that the whole of it is forwarded. */
export function splitText(text: string, subject = ''): TextSplit {
  if (isForward(subject)) return WHOLE;
  const all = lines(text);
  const forward = all.findIndex((line) => is(FORWARD, line));
  // Mail programs write the same header block over a reply and over a forward.
  const header = isReply(subject) ? headerQuote(all, forward < 0 ? all.length : forward) : -1;
  // Inside quoted history a forward mark is just part of that history.
  if (forward >= 0 && header < 0) return WHOLE;
  const region = header < 0 ? all.length : header;
  const signature = all.findLastIndex((line, i) => i < region && line.text === '-- ');

  let quote = trailingQuote(all, region);
  // A signature below the quoted text.
  if (quote < 0 && signature >= 0) quote = trailingQuote(all, signature);
  if (quote < 0) quote = header;
  else if (header >= 0 && quote > header) quote = header;

  const before = (end: number) => all.slice(0, end);
  // Quotes further up mean the replies are written between them; a quote alone is the message.
  if (quote >= 0 && (before(quote).some(quoted) || before(quote).every(blank))) quote = -1;

  return {
    quoteStart: quote < 0 ? null : (all[quote] as Line).start,
    signatureStart: signature < 0 ? null : (all[signature] as Line).start,
  };
}

/** The new text: without quote and signature, unless that would leave nothing. */
export function visibleText(text: string, split: TextSplit): string {
  const end = Math.min(split.quoteStart ?? text.length, split.signatureStart ?? text.length);
  const kept = text.slice(0, end).trimEnd();
  return kept.trim() ? kept : text;
}
