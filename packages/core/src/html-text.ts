import { convert, type HtmlToTextOptions } from 'html-to-text';

/** More than any mail a person reads; a hostile body is cut here. */
const MAX_HTML = 2_000_000;

const OPTIONS: HtmlToTextOptions = {
  wordwrap: false,
  limits: { maxDepth: 100 },
  selectors: [
    { selector: 'head', format: 'skip' },
    { selector: 'template', format: 'skip' },
    { selector: 'img', format: 'skip' },
    { selector: 'a', options: { ignoreHref: true } },
    ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({
      selector,
      options: { uppercase: false },
    })),
  ],
};

/** Plain text of an HTML body. Quoted blocks become `> ` lines. */
export function htmlToText(html: string): string {
  return convert(html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html, OPTIONS);
}
