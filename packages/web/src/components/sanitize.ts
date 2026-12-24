/**
 * Makes a sender's HTML fit to be shown in the frame. The frame runs no script and may
 * load nothing from elsewhere whatever gets through here; this is the first of the walls.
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
const REMOTE_IN_CSS = /url\(\s*['"]?\s*(https?:)?\/\//gi;
const PICTURE_DATA = /^\s*data:image\/(png|jpe?g|gif|webp|avif|bmp)[;,]/i;
const LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
/** Link text that reads as an address of its own. */
const SHOWN_ADDRESS =
  /^(?:https?:\/\/)?((?:[\p{L}\p{N}-]{1,63}\.){1,10}\p{L}{2,24})(?:[/?#:]\S*)?$/u;

export type Cleaned = { html: string; blockedRemote: number };

const hostOf = (address: string): string | null => {
  try {
    return new URL(address).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** The host a link's words name, if they name another than it goes to. */
function elsewhere(link: Element, target: URL): string | null {
  const named = SHOWN_ADDRESS.exec((link.textContent ?? '').trim())?.[1];
  const shown = named && hostOf(`https://${named}`);
  if (!shown || target.protocol === 'mailto:') return null;
  const real = target.hostname.replace(/^www\./, '');
  const related = real === shown || real.endsWith(`.${shown}`) || shown.endsWith(`.${real}`);
  return related ? null : real;
}

function links(root: Element): void {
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
    const real = elsewhere(link, target);
    if (real) {
      const warning = root.ownerDocument.createElement('span');
      warning.className = 'jm-goes-to';
      warning.textContent = ` (goes to ${real})`;
      link.after(warning);
    }
  }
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
  links(root);
  let blockedRemote = pictures(root, cidUrl);
  // The frame's policy stops these; they are counted so that the reader is told.
  for (const element of root.querySelectorAll('style, [style]')) {
    const css = element.tagName === 'STYLE' ? element.textContent : element.getAttribute('style');
    blockedRemote += css?.match(REMOTE_IN_CSS)?.length ?? 0;
  }
  const styles = [...root.querySelectorAll('head style')].map((style) => style.outerHTML);
  const body = root.querySelector('body');
  return { html: `${styles.join('')}${body?.outerHTML ?? ''}`, blockedRemote };
}
