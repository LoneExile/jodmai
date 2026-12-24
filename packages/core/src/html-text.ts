/**
 * Plain text of an HTML body, in one pass over the input. Mail is hostile: nothing here
 * may take more than linear time or give back much more than it was given, so there is
 * no tree, no nesting to walk and a limit on what is written.
 */
import { decodeHTML } from 'entities';

const MAX_TEXT = 1_000_000;
/** Deeper quoting keeps this many `>` marks. */
const MAX_QUOTE_MARKS = 8;

/**
 * Their content is not text of the message. A head is not listed: it is often left open,
 * and what it may hold is skipped by name.
 */
const SKIPPED = new Set([
  'script',
  'style',
  'title',
  'template',
  'iframe',
  'svg',
  'math',
  'select',
  'textarea',
]);
/** A blank line before and after. */
const PARAGRAPHS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'table',
  'ul',
  'ol',
  'hr',
  'dl',
]);
/** A new line before and after. */
const BLOCKS = new Set([
  'div',
  'li',
  'tr',
  'section',
  'article',
  'header',
  'footer',
  'nav',
  'aside',
  'main',
  'figure',
  'figcaption',
  'form',
  'fieldset',
  'address',
  'center',
  'dt',
  'dd',
  'caption',
  'menu',
]);
const TAG_NAME = /\/?([a-z][^\s/>]*)/iy;
const SPACE = /\s/;

type Tag = { name: string; closing: boolean; end: number; attributes: number };

/** The tag, comment or declaration starting at `<`, or null when it is only a `<`. */
function readTag(html: string, at: number): Tag | null {
  const next = html[at + 1];
  if (next === '!' || next === '?') {
    const marker = html.startsWith('<!--', at) ? '-->' : '>';
    const close = html.indexOf(marker, at + 2);
    const end = close < 0 ? html.length : close + marker.length;
    return { name: '', closing: false, end, attributes: 0 };
  }
  TAG_NAME.lastIndex = at + 1;
  const found = TAG_NAME.exec(html);
  if (!found) return null;
  const name = (found[1] as string).toLowerCase();
  const tag = { name, closing: next === '/', attributes: 0, end: html.length };
  // Attributes: only a quoted value may hold `>`.
  let i = TAG_NAME.lastIndex;
  let apart = true;
  while (i < html.length) {
    const char = html[i] as string;
    if (char === '>') {
      tag.end = i + 1;
      break;
    }
    if (char === '=') {
      i++;
      while (SPACE.test(html[i] ?? '')) i++;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        i = close < 0 ? html.length : close + 1;
      } else {
        while (i < html.length && html[i] !== '>' && !SPACE.test(html[i] as string)) i++;
      }
      apart = true;
      continue;
    }
    const separator = char === '/' || SPACE.test(char);
    if (apart && !separator) tag.attributes++;
    apart = separator;
    i++;
  }
  return tag;
}

/**
 * Finds where the content of a skipped element ends. An element that is never closed
 * hides nothing: the rest of a message must not vanish because one tag was left open.
 */
function skipper(html: string): (name: string, from: number) => number {
  // Searched to the end once: asking again for every opening tag would be quadratic.
  const unclosed = new Set<string>();
  return (name, from) => {
    if (unclosed.has(name)) return from;
    const end = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
    end.lastIndex = from;
    const found = end.exec(html);
    if (!found) unclosed.add(name);
    return found?.index ?? from;
  };
}

/** Collects lines, each with the quote depth it was written at. */
class Lines {
  private readonly done: { depth: number; text: string }[] = [];
  private current = '';
  private currentDepth = 0;
  /** Kept beside the line: asking the string would copy all of it each time. */
  private spaced = false;
  private breaks = 0;
  private size = 0;
  depth = 0;

  private get room(): number {
    return Math.max(0, MAX_TEXT - this.size - this.current.length);
  }

  get full(): boolean {
    return this.room === 0;
  }

  /** Asks for 1 (new line) or 2 (blank line) before the next text. */
  break(count: number): void {
    this.breaks = Math.max(this.breaks, count);
  }

  /** `<br>`: one more line end, at most one blank line. */
  lineBreak(): void {
    this.breaks = Math.min(this.breaks + 1, 2);
  }

  private push(depth: number, text: string): void {
    this.done.push({ depth, text });
    this.size += text.length + 1 + 2 * Math.min(depth, MAX_QUOTE_MARKS);
  }

  private flush(): void {
    if (this.breaks === 0) return;
    if (this.current || this.done.length > 0) {
      this.push(this.currentDepth, this.current);
      if (this.breaks > 1) this.push(Math.min(this.currentDepth, this.depth), '');
    }
    this.current = '';
    this.breaks = 0;
  }

  private append(text: string): void {
    const kept = text.slice(0, this.room);
    if (!kept) return;
    this.current += kept;
    this.spaced = kept.endsWith(' ');
  }

  add(text: string): void {
    this.flush();
    if (!this.current) this.currentDepth = this.depth;
    this.append(!this.current || this.spaced ? text.replace(/^ +/, '') : text);
  }

  /** Text as written, line ends and all. */
  preformatted(text: string): void {
    for (const [index, line] of text.split('\n', MAX_TEXT).entries()) {
      if (this.full) return;
      if (index > 0) {
        this.flush();
        this.push(this.currentDepth, this.current);
        this.current = '';
        this.currentDepth = this.depth;
      }
      this.flush();
      if (!this.current) this.currentDepth = this.depth;
      this.append(line);
    }
  }

  space(): void {
    if (this.current && this.breaks === 0 && !this.spaced) this.append(' ');
  }

  toString(): string {
    if (this.current) this.push(this.currentDepth, this.current);
    this.current = '';
    const written = this.done.map(
      ({ depth, text }) => '> '.repeat(Math.min(depth, MAX_QUOTE_MARKS)) + text.trimEnd(),
    );
    const first = written.findIndex((line) => line !== '');
    const last = written.findLastIndex((line) => line !== '');
    return first < 0
      ? ''
      : written
          .slice(first, last + 1)
          .join('\n')
          .slice(0, MAX_TEXT);
  }
}

/**
 * What opening a body may cost the tab it is read in. A browser's time grows faster than the
 * size of what it is given (long runs of text, elements with very many attributes), so past
 * any of these a body is shown as its text. `test/e2e/weight.spec.ts` holds them to a second.
 */
const MAX_MARKUP = 2_000_000;
/** Elements and comments: what the page has to walk. */
const MAX_NODES = 30_000;
const MAX_SHOWN_TEXT = 80_000;
const MAX_ATTRIBUTES = 100;
const MAX_ALL_ATTRIBUTES = 150_000;
/** A picture written into the mail weighs nothing to lay out. */
const DATA_PAYLOAD = /data:[^"'\s>)]*/gi;
const RUN_OF_SPACE = /[ \t\r\n\f]{2,}/g;

export function tooComplexToShow(html: string): boolean {
  let markup = html.length;
  for (const [payload] of html.matchAll(DATA_PAYLOAD)) markup -= payload.length;
  if (markup > MAX_MARKUP) return true;
  const skip = skipper(html);
  let nodes = 0;
  let attributes = 0;
  let text = 0;
  for (let from = 0; ; ) {
    const at = html.indexOf('<', from);
    const run = html.slice(from, at < 0 ? html.length : at);
    text += run.length;
    for (const [space] of run.matchAll(RUN_OF_SPACE)) text -= space.length - 1;
    if (text > MAX_SHOWN_TEXT) return true;
    if (at < 0) return false;
    const tag = readTag(html, at);
    from = tag?.end ?? at + 1;
    if (!tag) text++;
    if (!tag || tag.closing) continue;
    attributes += tag.attributes;
    if (++nodes > MAX_NODES || tag.attributes > MAX_ATTRIBUTES) return true;
    if (attributes > MAX_ALL_ATTRIBUTES) return true;
    // Style sheets and scripts are not laid out; the reader's page budgets styles itself.
    if (tag.name === 'style' || tag.name === 'script') from = skip(tag.name, from);
  }
}

/** Quoted blocks become `> ` lines. */
export function htmlToText(html: string): string {
  const lines = new Lines();
  const endOfSkipped = skipper(html);
  let preformatted = 0;

  const text = (raw: string) => {
    const decoded = raw.includes('&') ? decodeHTML(raw) : raw;
    if (preformatted > 0) return lines.preformatted(decoded.replace(/\r\n?/g, '\n'));
    const collapsed = decoded.replace(/\s+/g, ' ');
    if (collapsed.trim()) lines.add(collapsed);
    else if (collapsed) lines.space();
  };

  let i = 0;
  while (i < html.length && !lines.full) {
    const found = html.indexOf('<', i);
    const at = found < 0 ? html.length : found;
    // A run far beyond what is kept is cut before it is decoded.
    if (at > i) text(html.slice(i, Math.min(at, i + 2 * MAX_TEXT)));
    if (found < 0) break;
    const tag = readTag(html, at);
    if (!tag) {
      // A run of `<` is taken whole, so each is not its own step.
      let end = at + 1;
      while (html[end] === '<') end++;
      lines.add(html.slice(at, Math.min(end, at + MAX_TEXT)));
      i = end;
      continue;
    }
    i = tag.end;
    const { name, closing } = tag;
    // `<svg/>` opens nothing.
    if (!closing && SKIPPED.has(name) && html[tag.end - 2] !== '/') {
      i = endOfSkipped(name, i);
      continue;
    }
    if (name === 'br') lines.lineBreak();
    else if (PARAGRAPHS.has(name)) {
      lines.break(2);
      if (name === 'blockquote') lines.depth = Math.max(0, lines.depth + (closing ? -1 : 1));
      if (name === 'pre') preformatted = Math.max(0, preformatted + (closing ? -1 : 1));
    } else if (BLOCKS.has(name)) {
      lines.break(1);
      if (name === 'li' && !closing) lines.add('* ');
    } else if (name === 'td' || name === 'th') lines.space();
  }
  return lines.toString();
}
