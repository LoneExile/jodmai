/**
 * Which of a message's own pictures its HTML shows. A file leaves the list of files only
 * when the reader sees it in the body, so where that cannot be told, it stays listed.
 */
import { type DefaultTreeAdapterTypes, parse } from 'parse5';
import { tooComplexToShow } from './html-text.ts';

type Node = DefaultTreeAdapterTypes.Node;

/** Elements the cleaner takes out together with everything in them. */
const GONE = new Set(
  'annotation-xml audio iframe math noembed noframes noscript plaintext script svg template video xmp'.split(
    ' ',
  ),
);

/** A declaration that may keep a picture from being seen; escapes may spell any of them. */
const HIDES =
  /\\|display\s*:\s*none|visibility\s*:\s*(hidden|collapse)|opacity\s*:\s*0?\.?0*\s*([;!}]|$)|(^|[^-\w])(max-)?(width|height|font-size)\s*:\s*0(?![.\d])|position\s*:|transform|clip|content-visibility|filter\s*:|text-indent\s*:\s*-|margin[^;:]*:\s*-/i;

/** What a style sheet says, without the strings in it: a font's name may hold anything. */
const unquoted = (css: string) => css.replace(/"[^"\n]*"|'[^'\n]*'/g, '""');

const attribute = (element: DefaultTreeAdapterTypes.Element, name: string) =>
  element.attrs.find((one) => one.name === name)?.value;

/** The element itself keeps what is in it from being seen, or may. */
function hides(element: DefaultTreeAdapterTypes.Element): boolean {
  const style = attribute(element, 'style');
  return (
    attribute(element, 'hidden') !== undefined ||
    ['width', 'height'].some((name) => /^\s*[01](px)?\s*$/i.test(attribute(element, name) ?? '')) ||
    (style !== undefined && HIDES.test(style))
  );
}

/**
 * The Content-IDs shown by an `<img>` that stays when the HTML is cleaned (`placed`), and of
 * those the ones nothing is seen to hide (`visible`).
 */
export function picturesIn(html: string | null): { placed: Set<string>; visible: Set<string> } {
  const placed = new Set<string>();
  const visible = new Set<string>();
  // A body too large to be shown shows none, and is not worth reading to find out which.
  if (html === null || tooComplexToShow(html) || !/cid:/i.test(html)) return { placed, visible };
  let sheets = '';
  const stack: { node: Node; hidden: boolean }[] = [
    { node: parse(html, { scriptingEnabled: false }), hidden: false },
  ];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { node } = next;
    let { hidden } = next;
    if ('tagName' in node) {
      if (node.tagName === 'style') {
        for (const child of node.childNodes) if ('value' in child) sheets += `${child.value}\n`;
      }
      if (GONE.has(node.tagName)) continue;
      hidden ||= hides(node);
      const source = node.tagName === 'img' ? attribute(node, 'src')?.trim() : undefined;
      if (source && /^cid:/i.test(source)) {
        const written = source.slice(4);
        const ids = [written];
        try {
          ids.push(decodeURIComponent(written));
        } catch {
          // Not percent encoding after all: the reference stays as written.
        }
        for (const id of ids) {
          placed.add(id);
          if (!hidden) visible.add(id);
        }
      }
    }
    if ('childNodes' in node) {
      for (const child of node.childNodes) stack.push({ node: child, hidden });
    }
  }
  // Which of the pictures a sheet's rules reach is not worked out: one that hides hides all.
  return { placed, visible: HIDES.test(unquoted(sheets)) ? new Set() : visible };
}
