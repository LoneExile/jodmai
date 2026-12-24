/**
 * What a message's HTML refers to as a picture of its own: the sources of the `<img>`s that stay
 * when the HTML is cleaned. It says which files are listed apart, never which are listed.
 */
import { type DefaultTreeAdapterTypes, parse } from 'parse5';
import { tooComplexToShow } from './html-text.ts';

/** Elements the cleaner takes out together with everything in them. */
const GONE = new Set(
  'annotation-xml audio iframe math noembed noframes noscript plaintext script svg template video xmp'.split(
    ' ',
  ),
);

export function pictureSources(html: string | null): string[] {
  // A body too large to be shown shows none, and is not worth reading to find out which.
  if (html === null || tooComplexToShow(html) || !/cid:/i.test(html)) return [];
  const sources: string[] = [];
  const stack: DefaultTreeAdapterTypes.Node[] = [parse(html, { scriptingEnabled: false })];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if ('tagName' in node) {
      if (GONE.has(node.tagName)) continue;
      if (node.tagName === 'img') {
        const source = node.attrs.find((one) => one.name === 'src')?.value;
        if (source) sources.push(source);
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) stack.push(child);
  }
  return sources;
}
