/**
 * The document a sender's HTML is shown in: the second wall, complete without the first.
 * No script, nothing from anywhere but the message's own pictures and our fonts.
 */
import anuphan400 from '@fontsource/anuphan/400.css?inline';
import anuphan600 from '@fontsource/anuphan/600.css?inline';
import looped from '../thai-looped.css?inline';

/** Never `allow-scripts`: with it, `allow-same-origin` would hand the mail the app. */
export const SANDBOX = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';

const policy = (origin: string) =>
  [
    "default-src 'none'",
    // Attachments of the mail, and pictures from elsewhere that the server fetches when asked.
    `img-src ${origin}/api/attachments/ ${origin}/api/image data:`,
    "style-src 'unsafe-inline'",
    "font-src 'self'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');

// The mail's own styles come after these and win, but for what is in the layer.
const BASE = `
  html, body { margin: 0; padding: 0; height: auto !important; background: #fff; color: #14171f; }
  body { font: 15px/26px "IBM Plex Sans Thai Looped", "Anuphan", system-ui, sans-serif; }
  img { max-width: 100%; height: auto; }
  a { color: #2347b8; }
  /* In a layer, so that none of the mail's own \`!important\` rules wins. */
  @layer jm {
    /* What is switched off looks it. */
    .jm-off, .jm-off * { color: #5b6270 !important;
      -webkit-text-fill-color: currentcolor !important; -webkit-text-stroke: 0 !important;
      text-decoration: line-through !important; text-shadow: none !important;
      background: none !important; mix-blend-mode: normal !important;
      cursor: default !important; }
    .jm-off img { filter: grayscale(1) !important; opacity: 0.5 !important; }
    wbr { display: inline !important; }
    /* A layout wider than the screen lets go of its widths (\`jm-fit\`), and if that is not
       enough, of what keeps its lines whole (\`jm-wrap\`). */
    .jm-wrap body * { text-wrap-mode: wrap !important; }
    .jm-fit body { overflow-wrap: break-word !important; }
    /* Not \`max-width: 100%\` on everything: nested grids take Chromium down with it. */
    .jm-fit body, .jm-fit body * { min-width: 0 !important; }
    .jm-fit body, .jm-fit body :not(img, table) { width: auto !important; }
    /* Each level of a long quoted chain takes as little as still sets it apart. */
    .jm-fit body blockquote { margin-left: 0 !important; margin-right: 0 !important;
      padding-left: 6px !important; }
    .jm-fit body table { width: 100% !important; }
    .jm-fit body img { max-width: 100% !important; }
    .jm-fit body :is(td, th) { padding-left: 4px !important; padding-right: 4px !important; }
  }
`;

/**
 * For a mail with no colour of its own, while the app is dark: the app's text and link colours
 * on its raised surface, so that the mail is still a sheet of its own. A mail that sets any
 * colour is never given this, since half-changed colours make words unreadable.
 *
 * It is a sheet of its own, switched by its `media`: when the frame is written, and in place
 * when the theme changes. No class or attribute of the page says which theme it is, so the
 * mail's styles cannot ask, and nothing a mail carries can switch it on.
 */
const THEMED = `
  :root { color-scheme: dark; }
  html, body { background: #1d2027; color: #eceef3; }
  a { color: #93aeff; }
  @layer jm {
    .jm-off, .jm-off * { color: #a8afbd !important; }
  }
`;

export const darkMedia = (dark: boolean) => (dark ? 'all' : 'not all');

export const frameDocument = (
  html: string,
  origin: string,
  themed: boolean,
  dark: boolean,
) => `<!doctype html><html><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy(origin)}">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>${anuphan400}${anuphan600}${looped}${BASE}</style>${themed ? `<style media="${darkMedia(dark)}">${THEMED}</style>` : ''}</head>${html}</html>`;
