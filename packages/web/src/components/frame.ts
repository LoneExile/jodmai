/**
 * The document a sender's HTML is shown in: the second wall, complete without the first.
 * No script, nothing from anywhere but the message's own pictures and our fonts.
 */
import anuphan400 from '@fontsource/anuphan/400.css?inline';
import anuphan600 from '@fontsource/anuphan/600.css?inline';
import looped400 from '@fontsource/ibm-plex-sans-thai-looped/thai-400.css?inline';
import looped700 from '@fontsource/ibm-plex-sans-thai-looped/thai-700.css?inline';

/** Never `allow-scripts`: with it, `allow-same-origin` would hand the mail the app. */
export const SANDBOX = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';

const policy = (origin: string) =>
  [
    "default-src 'none'",
    `img-src ${origin}/api/attachments/ data:`,
    "style-src 'unsafe-inline'",
    "font-src 'self'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');

// The mail's own styles come after these and win, but for what is switched off.
const BASE = `
  html, body { margin: 0; padding: 0; height: auto !important; background: #fff; color: #14171f; }
  body { font: 15px/26px "IBM Plex Sans Thai Looped", "Anuphan", system-ui, sans-serif;
    overflow-wrap: anywhere; }
  img { max-width: 100%; height: auto; }
  a { color: #2347b8; }
  .jm-off, .jm-off * { color: #5b6270 !important; text-decoration: line-through !important;
    cursor: default !important; }
`;

export const frameDocument = (html: string, origin: string) => `<!doctype html><html><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy(origin)}">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>${anuphan400}${anuphan600}${looped400}${looped700}${BASE}</style></head>${html}</html>`;
