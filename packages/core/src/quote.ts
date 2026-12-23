/**
 * Where the quoted original and the signature of a plain text begin. Used to trim what is
 * shown, never what is stored, so doubt means "not a quote".
 */

export type TextSplit = { quoteStart: number | null; signatureStart: number | null };

/** Longer lines are never a mark of any kind. */
const MAX_MARK = 500;
const ORIGINAL = /^-{2,}\s*(original message|forwarded message|ข้อความเดิม|ข้อความที่ส่งต่อ)\s*-{2,}\s*$/i;
const RULE = /^_{20,}\s*$/;
const HEADER = {
  from: /^\*?(from|จาก)\*?\s*:/i,
  date: /^\*?(sent|date|ส่ง|ส่งเมื่อ|วันที่)\*?\s*:/i,
  subject: /^\*?(subject|เรื่อง|หัวเรื่อง)\*?\s*:/i,
};
const ATTRIBUTION = /(wrote|เขียนว่า|เขียน)\s*:\s*$/i;
/** How an attribution that wraps onto a second line begins. */
const ATTRIBUTION_OPENING = /^(on|เมื่อ|ใน)\s/i;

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

/** The first line of an "Original Message" mark or of a copied header block. */
function headerQuote(all: Line[]): number {
  for (let i = 0; i < all.length; i++) {
    if (is(ORIGINAL, all[i])) return i;
    if (!is(HEADER.from, all[i])) continue;
    const next = all.slice(i + 1, i + 6);
    if (next.some((l) => is(HEADER.date, l)) && next.some((l) => is(HEADER.subject, l))) {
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
  if (first < 0) return -1;
  if (is(ATTRIBUTION, all[i - 1])) {
    // "On … <…>" may stand on the line before "wrote:".
    if (!is(ATTRIBUTION_OPENING, all[i - 1]) && is(ATTRIBUTION_OPENING, all[i - 2])) return i - 2;
    return i - 1;
  }
  return first;
}

export function splitText(text: string): TextSplit {
  const all = lines(text);
  const header = headerQuote(all);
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
