/**
 * Makes a sender's HTML fit to be shown: the first wall, complete without the frame's
 * policy. Nothing that acts, loads or connects is left in it.
 */
import { BREAK, unspacedBreaker } from '@jodmai/core/line-breaks';
import DOMPurify from 'dompurify';

/** Elements that act, send, embed or move the reader, none of which a letter needs. */
const DROPPED = [
  // In numbers, a browser takes for ever over them or crashes; their words stay.
  'marquee',
  'rb',
  'rp',
  'rt',
  'rtc',
  'ruby',
  'applet',
  'audio',
  'base',
  'button',
  'dialog',
  'embed',
  'form',
  'frame',
  'frameset',
  'iframe',
  'input',
  'link',
  'math',
  'meta',
  'noscript',
  'object',
  'option',
  'portal',
  'script',
  'select',
  'source',
  'svg',
  'template',
  'textarea',
  'track',
  'video',
];
const DROPPED_ATTRIBUTES = [
  'action',
  'autofocus',
  'background',
  'formaction',
  'ping',
  'poster',
  // Of a `<col>`: thousands of columns each. (`colspan` is another attribute.)
  'span',
  'srcdoc',
  'srcset',
];

const REMOTE = /^\s*(https?:)?\/\//i;
/**
 * A style value that fetches something, or whose fetching cannot be seen: what the browser only
 * works out when it uses the value it keeps as written, and escapes spell any word.
 */
const FETCHES = /url\(|image-set\(|image\(|cross-fade\(|var\(|env\(|if\(|attr\(|\\/i;
const REMOTE_IN_CSS = /(https?:)?\/\//i;
const PICTURE_DATA = /^\s*data:image\/(png|jpe?g|gif|webp|avif|bmp)[;,]/i;
const LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
/** Link text that reads as an address of its own. */
const SHOWN_ADDRESS =
  /^(?:https?:\/\/)?((?:[\p{L}\p{N}-]{1,63}\.){1,10}\p{L}{2,24})(?:[/?#:]\S*)?$/u;

/**
 * What the browser may be asked to match against a mail's elements. Past any of these the tab
 * would hang or wait, and the body is shown as text; `test/e2e/weight.spec.ts` holds them.
 */
const MOST_CSS = 200_000;
const MOST_SELECTORS = 5_000;
/** Selectors times what each element asks of one: itself, its ancestors and their classes. */
const MOST_WORK = 300_000_000;
/** Text whose every space and line the styles may keep. */
const MOST_KEPT_TEXT = 80_000;
/**
 * Breaking inside words costs each line its whole run: a body affords it while the squares of
 * its runs stay below this, and otherwise scrolls sideways where a word is too long.
 */
const MOST_SQUARES = 1_000_000;
/**
 * The runs that still cost once long ones have their breaks: of Thai and its like, broken by
 * dictionary, one longer than their phrases are.
 */
const RUNS = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]{101,}/g;
/** Selectors that read through attribute values. */
const MOST_READING = 100;
/** Longer than any honest declaration, and generated text or list marks multiply it. */
const MOST_VALUE = 1_000;
/** Each of these searches the elements around the one it is tried on, for every element. */
const SEARCHES = /:has\(|\s~\s|:nth-[a-z-]+\([^)]*\sof\s/;
/** Each of these can make a browser take seconds over a page it otherwise shows at once. */
const SLOW = new Set([
  // Breaking inside words makes a narrow page pay, line after line, for the whole run.
  '-webkit-hyphens',
  '-webkit-line-break',
  'hyphens',
  'line-break',
  'overflow-wrap',
  'word-break',
  'word-wrap',
  // Columns, layers and pictures of the page, worked out element by element.
  'backdrop-filter',
  'column-count',
  'column-width',
  'filter',
  'perspective',
  'rotate',
  'scale',
  'transform',
  'translate',
  'will-change',
]);

export type Cleaned = {
  /** The sheets and the body; empty when the mail asks too much of the browser. */
  html: string;
  tooCostly: boolean;
  blockedRemote: number;
  /** The mail sets a colour of its own, so all of it is shown as sent, on white. */
  coloured: boolean;
  /** Links whose words name another host than they go to; the app says so itself. */
  elsewhere: { shown: string; real: string }[];
};

const hostOf = (address: string): string | null => {
  try {
    return new URL(address).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** The host a link's words name, if they name another than it goes to. */
function elsewhere(link: Element, target: URL): { shown: string; real: string } | null {
  // Marks nobody sees do not hide what the words say.
  const read = (link.textContent ?? '').replace(/\p{Cf}/gu, '').trim();
  const named = SHOWN_ADDRESS.exec(read)?.[1];
  const shown = named && hostOf(`https://${named}`);
  if (!shown || target.protocol === 'mailto:') return null;
  const real = target.hostname.replace(/^www\./, '');
  const related = real === shown || real.endsWith(`.${shown}`) || shown.endsWith(`.${real}`);
  return related ? null : { shown, real };
}

function links(root: Element): Cleaned['elsewhere'] {
  const found = new Map<string, Cleaned['elsewhere'][number]>();
  for (const link of root.querySelectorAll('a, area')) {
    const href = link.getAttribute('href');
    if (href === null) continue;
    let target: URL;
    try {
      // No base: what is not an address of its own goes nowhere.
      target = new URL(href);
    } catch {
      link.removeAttribute('href');
      continue;
    }
    if (!LINK_SCHEMES.has(target.protocol)) {
      link.removeAttribute('href');
      continue;
    }
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
    const other = elsewhere(link, target);
    if (other) found.set(`${other.shown} ${other.real}`, other);
  }
  return [...found.values()];
}

/** What a mail's styles ask of the browser, added up as they are cleaned. */
type Spent = {
  selectors: number;
  reading: number;
  blocked: number;
  keepsSpace: boolean;
  /** Some declaration paints something: text, a background, a line or a shadow. */
  coloured: boolean;
};

/** Properties that paint, and the values with which they paint nothing of their own. */
const PAINTS =
  /color|^background-image$|^border-image-source$|^mix-blend-mode$|shadow$|^fill$|^stroke$/;
const UNPAINTED = new Set(
  'initial inherit unset revert revert-layer currentcolor transparent none auto normal'.split(' '),
);
/** The same said in attributes. (A `background` picture is taken out altogether.) */
const PAINTED = '[bgcolor], [color], body[text], body[link], body[vlink], body[alink]';

/**
 * The declarations of a style that fetch nothing. They are read from the browser's own
 * understanding of them, so that no way of spelling a word hides it.
 */
function quiet(style: CSSStyleDeclaration, spent: Spent): string {
  const kept: string[] = [];
  for (const property of style) {
    const value = style.getPropertyValue(property);
    // A custom property is kept as written, escapes and all: none is allowed.
    if (property.startsWith('--') || !value) continue;
    // Generated text is repeated on every element a rule reaches.
    if (property === 'content' || value.length > MOST_VALUE || SLOW.has(property)) continue;
    // The app says which scheme a mail is read in, not the mail.
    if (property === 'color-scheme') continue;
    if (property === 'display' && value.includes('ruby')) continue;
    if (property.startsWith('white-space')) {
      if (value.includes('break-spaces')) continue;
      if (/pre|preserve/.test(value)) spent.keepsSpace = true;
    }
    if (FETCHES.test(value)) {
      if (REMOTE_IN_CSS.test(value)) spent.blocked++;
      continue;
    }
    // `all` puts back the browser's own colours, black text among them.
    if (property === 'all' || (PAINTS.test(property) && !UNPAINTED.has(value))) {
      spent.coloured = true;
    }
    const important = style.getPropertyPriority(property) ? ' !important' : '';
    kept.push(`${property}: ${value}${important};`);
  }
  return kept.join(' ');
}

/**
 * A media query as a light screen answers it. A mail's own dark rules on the app's white
 * would change half its colours; without them it is shown whole, as sent to a light screen.
 */
const asLight = (media: string) =>
  media.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi, (_, scheme: string) =>
    scheme.toLowerCase() === 'dark' ? '(max-width: 0px)' : '(min-width: 0px)',
  );

/** A style sheet's rules again, without @import, @font-face and whatever else is not one of these. */
function rules(list: CSSRuleList, spent: Spent): string {
  return Array.from(list, (rule) => {
    if (rule instanceof CSSStyleRule) {
      const selector = rule.selectorText;
      if (SEARCHES.test(selector)) return '';
      const count = selector.split(',').length;
      spent.selectors += count;
      if (/[*~]=/.test(selector)) spent.reading += count;
      const nested = rules(rule.cssRules, spent);
      return `${selector} { ${quiet(rule.style, spent)} ${nested} }`;
    }
    if (rule instanceof CSSMediaRule) {
      return `@media ${asLight(rule.media.mediaText)} { ${rules(rule.cssRules, spent)} }`;
    }
    if (rule instanceof CSSSupportsRule && !FETCHES.test(rule.conditionText)) {
      return `@supports ${rule.conditionText} { ${rules(rule.cssRules, spent)} }`;
    }
    return '';
  }).join('\n');
}

/** What matching one selector against every element asks: each may walk all above it. */
function weight(root: Element): number {
  const above = new Map<Element | null, number>();
  let total = 0;
  // In document order, so a parent is weighed before its children.
  for (const element of root.getElementsByTagName('*')) {
    const carried = above.get(element.parentElement) ?? 0;
    total += 1 + carried;
    above.set(element, carried + 1 + element.classList.length);
  }
  return total;
}

/**
 * Cleans the styles and gathers every sheet into one: a browser takes many small ones far
 * longer than their sum. Says when showing them would cost too much.
 */
function styles(root: Element): {
  sheet: string;
  blocked: number;
  tooCostly: boolean;
  coloured: boolean;
} {
  const elements = [...root.querySelectorAll('style')];
  const length = elements.reduce((sum, element) => sum + (element.textContent?.length ?? 0), 0);
  if (length > MOST_CSS) return { sheet: '', blocked: 0, tooCostly: true, coloured: false };
  const spent: Spent = {
    selectors: 0,
    reading: 0,
    blocked: 0,
    keepsSpace: false,
    coloured: false,
  };
  const sheets = elements.map((element) => {
    const written = element.textContent ?? '';
    const type = element.getAttribute('type');
    const media = element.getAttribute('media');
    element.remove();
    if (type && type.toLowerCase() !== 'text/css') return '';
    // Ignores @import, and fetches nothing: the sheet is never applied to a page.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(written);
    spent.blocked += written.match(/@import/gi)?.length ?? 0;
    const kept = rules(sheet.cssRules, spent);
    if (!media) return kept;
    // As the browser reads it, so the attribute cannot write rules of its own.
    return `@media ${asLight(new CSSStyleSheet({ media }).media.mediaText)} { ${kept} }`;
  });
  for (const element of root.querySelectorAll<HTMLElement>('[style]')) {
    element.setAttribute('style', quiet(element.style, spent));
  }
  const tooCostly =
    spent.selectors > MOST_SELECTORS ||
    spent.reading > MOST_READING ||
    (spent.selectors > 0 && spent.selectors * weight(root) > MOST_WORK) ||
    (spent.keepsSpace && (root.textContent?.length ?? 0) > MOST_KEPT_TEXT);
  // "<" would end the element when the page is written out again.
  return {
    sheet: sheets.join('\n').replaceAll('<', '\\3c '),
    blocked: spent.blocked,
    tooCostly,
    coloured: spent.coloured,
  };
}

/**
 * A picture given both sides keeps their shape when it is made narrower: not the shape of
 * what was sent, which for a spacer is a single dot.
 */
function keepShape(picture: Element): void {
  const width = Number(picture.getAttribute('width'));
  const height = Number(picture.getAttribute('height'));
  if (width > 0 && height > 0) (picture as HTMLElement).style.aspectRatio = `${width} / ${height}`;
}

type Sources = {
  cidUrl: (source: string) => string | null;
  /** Where the server serves a picture from elsewhere, once it is to be shown. */
  remoteUrl?: ((source: string) => string | null) | undefined;
};

/**
 * Only pictures the message carries are shown, and those from elsewhere that are asked for;
 * returns how many elsewhere were not.
 */
function pictures(root: Element, { cidUrl, remoteUrl }: Sources): number {
  let blocked = 0;
  for (const picture of root.querySelectorAll('img, image')) {
    keepShape(picture);
    const source = picture.getAttribute('src');
    if (source === null) continue;
    if (/^\s*cid:/i.test(source)) {
      const url = cidUrl(source);
      if (url) picture.setAttribute('src', url);
      else picture.removeAttribute('src');
    } else if (!PICTURE_DATA.test(source)) {
      const served = REMOTE.test(source) ? remoteUrl?.(source.trim()) : null;
      if (served) picture.setAttribute('src', served);
      else {
        if (REMOTE.test(source)) blocked++;
        picture.removeAttribute('src');
      }
    }
  }
  return blocked;
}

/** Elements that start on a line of their own, so that a run of letters ends before them. */
const OWN_LINE = new Set(
  'address article aside blockquote br caption center dd div dl dt figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tbody td th tr ul'.split(
    ' ',
  ),
);

/**
 * Long unspaced runs get their breaks, through whatever elements they run. Says whether the
 * body can afford to have the rest of its long words broken where they do not fit a line.
 */
function breakRuns(body: Element): boolean {
  const broken = unspacedBreaker();
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const texts: (Text | null)[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) texts.push(node);
    else if (OWN_LINE.has((node as Element).localName)) texts.push(null);
  }
  let marked = '';
  for (const node of texts) {
    if (!node) {
      marked += broken(' ');
      continue;
    }
    const written = broken(node.data);
    marked += written;
    if (written === node.data) continue;
    node.replaceWith(
      ...written
        .split(BREAK)
        .flatMap((piece, i) => (i === 0 ? [piece] : [document.createElement('wbr'), piece])),
    );
  }
  let squares = 0;
  for (const [run] of marked.matchAll(RUNS)) squares += run.length ** 2;
  return squares <= MOST_SQUARES;
}

export function sanitizeMailHtml(html: string, sources: Sources): Cleaned {
  // The browser's own parser reads it, so what is cleaned is what would have been shown.
  const root = DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: true,
    RETURN_DOM: true,
    FORBID_TAGS: DROPPED,
    FORBID_ATTR: DROPPED_ATTRIBUTES,
    ALLOW_DATA_ATTR: false,
  }) as HTMLElement;
  // What is switched off is styled by the app alone, so that it cannot be made to look live.
  for (const off of root.querySelectorAll('.jm-off, .jm-off *')) off.removeAttribute('style');
  const { sheet, blocked, tooCostly, coloured: styled } = styles(root);
  if (tooCostly) return { html: '', tooCostly, blockedRemote: 0, coloured: true, elsewhere: [] };
  const coloured = styled || root.querySelector(PAINTED) !== null;
  const other = links(root);
  const blockedRemote = pictures(root, sources) + blocked;
  const body = root.querySelector('body');
  // A long word that does not fit its line is broken. Not `anywhere`, which would let a
  // table squeeze a column until its words come apart.
  const wrap = body && breakRuns(body) ? 'body { overflow-wrap: break-word; }\n' : '';
  const head = `<style>${wrap}${sheet}</style>`;
  return {
    html: `${head}${body?.outerHTML ?? ''}`,
    tooCostly,
    blockedRemote,
    coloured,
    elsewhere: other,
  };
}
