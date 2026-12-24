/**
 * A message's HTML as a browser would build it, read once: whether opening it would hold up the
 * tab, and which pictures of its own it shows.
 */
import { type DefaultTreeAdapterTypes, defaultTreeAdapter, parse } from 'parse5';
import { tooManyAttributes } from './html-text.ts';

/**
 * A browser's time grows faster than the size of what it is given, so past any of these a body
 * is shown as its text. `test/e2e/weight.spec.ts` holds them to a second.
 */
const MAX_MARKUP = 2_000_000;
/** Elements and comments, with those the browser adds by itself. */
const MAX_NODES = 30_000;
const MAX_DEPTH = 120;
const MAX_CLASSES = 50;
const MAX_SHOWN_TEXT = 80_000;
/** Rules and functions of a style nested deeper than anyone writes crash the browser. */
const MAX_NESTING = 64;
const CLOSERS: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
/** A picture written into the mail weighs nothing to lay out. */
const DATA_PAYLOAD = /data:[^"'\s>)]*/gi;
const RUN_OF_SPACE = /[ \t\r\n\f]{2,}/g;
/** Their whitespace is shown as written. */
const PRESERVING = new Set(['listing', 'plaintext', 'pre', 'textarea', 'xmp']);
/** What they hold is not laid out; the reader's page budgets style sheets itself. */
const UNSEEN = new Set(['script', 'style', 'template', 'title']);
/** Elements the cleaner takes out together with everything in them. */
const GONE = new Set(
  'annotation-xml audio iframe math noembed noframes noscript plaintext script svg template video xmp'.split(
    ' ',
  ),
);

type Node = DefaultTreeAdapterTypes.Node;
type Parent = DefaultTreeAdapterTypes.ParentNode;
type Child = DefaultTreeAdapterTypes.ChildNode;

const TOO_MUCH = new Error('more than a page lays out quickly');

/**
 * Reads on in a style, `open` holding the closers it still waits for. As a browser pairs them,
 * a closer of another kind closes nothing.
 */
function nest(css: string, open: string[]): void {
  for (const [mark] of css.matchAll(/[{}()[\]]/g)) {
    const closer = CLOSERS[mark];
    if (closer) {
      if (open.push(closer) > MAX_NESTING) throw TOO_MUCH;
    } else if (open.at(-1) === mark) {
      open.pop();
    }
  }
}

/** The builder `parse5` is given: it stops as soon as the page would be too much. */
function counting(): typeof defaultTreeAdapter {
  let nodes = 0;
  let text = 0;
  const depth = new WeakMap<object, number>();
  const preserved = new WeakSet<object>();
  const sheets = new WeakMap<object, string[]>();
  const node = () => {
    if (++nodes > MAX_NODES) throw TOO_MUCH;
  };
  const placed = (parent: Parent, child: Child) => {
    const level = (depth.get(parent) ?? 0) + 1;
    if (level > MAX_DEPTH) throw TOO_MUCH;
    depth.set(child, level);
    if (preserved.has(parent) || ('tagName' in child && PRESERVING.has(child.tagName))) {
      preserved.add(child);
    }
  };
  const written = (parent: Parent, chars: string) => {
    if ('tagName' in parent && parent.tagName === 'style') {
      const open = sheets.get(parent) ?? [];
      sheets.set(parent, open);
      nest(chars, open);
    }
    if ('tagName' in parent && UNSEEN.has(parent.tagName)) return;
    text += chars.length;
    if (!preserved.has(parent)) {
      for (const [space] of chars.matchAll(RUN_OF_SPACE)) text -= space.length - 1;
    }
    if (text > MAX_SHOWN_TEXT) throw TOO_MUCH;
  };
  return {
    ...defaultTreeAdapter,
    createElement(tagName, namespaceURI, attrs) {
      node();
      const classes = attrs.find((one) => one.name === 'class')?.value;
      if (classes && (classes.match(/\S+/g)?.length ?? 0) > MAX_CLASSES) throw TOO_MUCH;
      const style = attrs.find((one) => one.name === 'style')?.value;
      if (style) nest(style, []);
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    createCommentNode(data) {
      node();
      return defaultTreeAdapter.createCommentNode(data);
    },
    appendChild(parent, child) {
      placed(parent, child);
      defaultTreeAdapter.appendChild(parent, child);
    },
    insertBefore(parent, child, before) {
      placed(parent, child);
      defaultTreeAdapter.insertBefore(parent, child, before);
    },
    insertText(parent, chars) {
      written(parent, chars);
      defaultTreeAdapter.insertText(parent, chars);
    },
    insertTextBefore(parent, chars, before) {
      written(parent, chars);
      defaultTreeAdapter.insertTextBefore(parent, chars, before);
    },
  };
}

/** The sources of the `<img>`s that stay when the HTML is cleaned. */
function pictureSources(document: Node): string[] {
  const sources: string[] = [];
  const stack: Node[] = [document];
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

export type Shown = {
  /** Such a body is not rendered. */
  tooComplex: boolean;
  /** Which files are listed apart, never which are listed. */
  pictures: string[];
};

export function readShown(html: string | null): Shown {
  if (html === null) return { tooComplex: false, pictures: [] };
  let markup = html.length;
  for (const [payload] of html.matchAll(DATA_PAYLOAD)) markup -= payload.length;
  // Before the parser, which takes a long time over very many attributes.
  if (markup > MAX_MARKUP || tooManyAttributes(html)) return { tooComplex: true, pictures: [] };
  try {
    const document = parse(html, { scriptingEnabled: false, treeAdapter: counting() });
    const pictures = /cid:/i.test(html) ? pictureSources(document) : [];
    return { tooComplex: false, pictures };
  } catch (error) {
    if (error !== TOO_MUCH) throw error;
    return { tooComplex: true, pictures: [] };
  }
}
