/**
 * Makes a sender's HTML fit to be shown: the first wall, complete without the frame's
 * policy. Nothing that acts, loads or connects is left in it.
 */
import DOMPurify from 'dompurify';

/** Elements that act, send, embed or move the reader, none of which a letter needs. */
const DROPPED = [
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

export type Cleaned = {
  html: string;
  blockedRemote: number;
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

/**
 * The declarations of a style that fetch nothing. They are read from the browser's own
 * understanding of them, so that no way of spelling a word hides it.
 */
function quiet(style: CSSStyleDeclaration, blocked: () => void): string {
  const kept: string[] = [];
  for (const property of style) {
    const value = style.getPropertyValue(property);
    // A custom property is kept as written, escapes and all: none is allowed.
    if (property.startsWith('--') || !value) continue;
    if (FETCHES.test(value)) {
      if (REMOTE_IN_CSS.test(value)) blocked();
      continue;
    }
    const important = style.getPropertyPriority(property) ? ' !important' : '';
    kept.push(`${property}: ${value}${important};`);
  }
  return kept.join(' ');
}

/** A style sheet's rules again, without @import, @font-face and whatever else is not one of these. */
function rules(list: CSSRuleList, blocked: () => void): string {
  return Array.from(list, (rule) => {
    if (rule instanceof CSSStyleRule) {
      const nested = rules(rule.cssRules, blocked);
      return `${rule.selectorText} { ${quiet(rule.style, blocked)} ${nested} }`;
    }
    if (rule instanceof CSSMediaRule) {
      return `@media ${rule.media.mediaText} { ${rules(rule.cssRules, blocked)} }`;
    }
    if (rule instanceof CSSSupportsRule && !FETCHES.test(rule.conditionText)) {
      return `@supports ${rule.conditionText} { ${rules(rule.cssRules, blocked)} }`;
    }
    return '';
  }).join('\n');
}

function styles(root: Element): number {
  let count = 0;
  const blocked = () => {
    count++;
  };
  for (const element of root.querySelectorAll('style')) {
    const sheet = new CSSStyleSheet();
    // Ignores @import, and fetches nothing: the sheet is never applied to a page.
    sheet.replaceSync(element.textContent ?? '');
    count += element.textContent?.match(/@import/gi)?.length ?? 0;
    // "<" would end the element when the page is written out again.
    element.textContent = rules(sheet.cssRules, blocked).replaceAll('<', '\\3c ');
  }
  for (const element of root.querySelectorAll<HTMLElement>('[style]')) {
    element.setAttribute('style', quiet(element.style, blocked));
  }
  return count;
}

/** Only pictures the message carries are shown; returns how many elsewhere were not. */
function pictures(root: Element, cidUrl: (cid: string) => string | null): number {
  let blocked = 0;
  for (const picture of root.querySelectorAll('img, image')) {
    const source = picture.getAttribute('src');
    if (source === null) continue;
    if (/^\s*cid:/i.test(source)) {
      const url = cidUrl(source.trim().slice(4));
      if (url) picture.setAttribute('src', url);
      else picture.removeAttribute('src');
    } else if (!PICTURE_DATA.test(source)) {
      if (REMOTE.test(source)) blocked++;
      picture.removeAttribute('src');
    }
  }
  return blocked;
}

export function sanitizeMailHtml(
  html: string,
  { cidUrl }: { cidUrl: (cid: string) => string | null },
): Cleaned {
  // The browser's own parser reads it, so what is cleaned is what would have been shown.
  const root = DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: true,
    RETURN_DOM: true,
    FORBID_TAGS: DROPPED,
    FORBID_ATTR: DROPPED_ATTRIBUTES,
    ALLOW_DATA_ATTR: false,
  }) as HTMLElement;
  const other = links(root);
  const blockedRemote = pictures(root, cidUrl) + styles(root);
  const sheets = [...root.querySelectorAll('head style')].map((style) => style.outerHTML);
  const body = root.querySelector('body');
  return { html: `${sheets.join('')}${body?.outerHTML ?? ''}`, blockedRemote, elsewhere: other };
}
