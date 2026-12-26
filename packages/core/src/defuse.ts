/**
 * For mail that is marked suspicious: its HTML with every target taken out, so that nothing
 * in it can be followed whatever shows it, and a list of where its links went. The mail is
 * read by a parser that builds what a browser builds.
 */
import { type DefaultTreeAdapterTypes, parse, serialize, serializeOuter } from 'parse5';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

export type Link = { text: string; target: string };
export type Defused = {
  html: string;
  links: Link[];
  /** Targets beyond those listed. */
  more: number;
};

/** Attributes that are followed or sent to, on whatever element they stand. */
const TARGETS = new Set(['href', 'action', 'formaction', 'ping', 'srcdoc']);
/**
 * Elements that are a target themselves, or whose insides another reader of the same bytes
 * might take for something else: they go, with all they hold.
 */
const DROPPED = new Set([
  'area',
  'base',
  'embed',
  'frame',
  'frameset',
  'iframe',
  'math',
  'meta',
  'noembed',
  'noframes',
  'noscript',
  'object',
  'plaintext',
  'script',
  'svg',
  'template',
  'xmp',
]);
const MOST_LINKS = 50;
const MOST_TEXT = 200;
const MOST_TARGET = 500;
/** Nodes read for one link's words. */
const MOST_NODES = 500;

const isElement = (node: Node): node is Element => 'tagName' in node;
const inside = (node: Node): Node[] => [
  ...('childNodes' in node ? node.childNodes : []),
  ...('content' in node ? node.content.childNodes : []),
];

/** Every node below, in the order written; no recursion, however deep the mail goes. */
function* walk(from: Node): Generator<Node> {
  const waiting = inside(from).reverse();
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    yield node;
    const below = inside(node);
    for (let i = below.length - 1; i >= 0; i--) waiting.push(below[i] as Node);
  }
}

function words(element: Element): string {
  let text = '';
  let read = 0;
  for (const node of walk(element)) {
    if ('value' in node) text += node.value;
    if (++read === MOST_NODES || text.length > MOST_TEXT * 2) break;
  }
  return text
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MOST_TEXT);
}

export function defuse(html: string): Defused {
  const document = parse(html, { scriptingEnabled: false });
  const links = new Map<string, Link>();
  const targets = new Set<string>();
  const gone: Node[] = [];
  for (const node of walk(document)) {
    if (node.nodeName === '#comment') {
      gone.push(node);
      continue;
    }
    if (!isElement(node)) continue;
    const href = node.attrs.find((attribute) => attribute.name === 'href')?.value.trim();
    if (href && !href.startsWith('#') && ['a', 'area'].includes(node.tagName)) {
      const target = href.slice(0, MOST_TARGET);
      targets.add(target);
      if (!links.has(target) && links.size < MOST_LINKS) {
        links.set(target, { text: words(node), target });
      }
    }
    if (DROPPED.has(node.tagName)) {
      gone.push(node);
      continue;
    }
    node.attrs = node.attrs.filter((attribute) => !TARGETS.has(attribute.name));
    if (node.tagName === 'a') {
      // No link any more, and no mail style for links reaches it.
      node.tagName = 'span';
      node.nodeName = 'span';
      const styled = node.attrs.find((attribute) => attribute.name === 'class');
      if (styled) styled.value = `jm-off ${styled.value}`;
      else node.attrs.push({ name: 'class', value: 'jm-off' });
    }
  }
  // Each parent's list is made again once: taking nodes out one by one would search it each time.
  const removed = new Set<Node>(gone);
  const parents = new Set(gone.flatMap((node) => ('parentNode' in node ? [node.parentNode] : [])));
  for (const parent of parents) {
    if (parent) parent.childNodes = parent.childNodes.filter((child) => !removed.has(child));
  }
  return {
    html: serialize(document),
    links: [...links.values()],
    more: targets.size - links.size,
  };
}

/** Elements that speak for the whole document they are put into. */
const DOCUMENT_WIDE = new Set([...DROPPED, 'link', 'style', 'title']);
/** Attributes that fetch something, or draw it, when a mail is shown. */
const FETCHES = new Set([
  'background',
  'data',
  'dynsrc',
  'imagesrcset',
  'lowsrc',
  'poster',
  'srcset',
  'style',
]);
const EMBEDDED = /^\s*(?:cid:|data:image\/)/i;
/** What is drawn inside it, placed or pulled however, stays inside it. */
const OWN_BOX = 'position:relative;overflow:hidden;contain:paint;transform:translateZ(0)';
const COLOUR = /^#?[0-9a-z]+$/i;

/** What `<body>` says of itself, said by a box in its place. */
function ofBody(body: Element, suspicious: boolean): Element['attrs'] {
  const value = (name: string) => body.attrs.find((attribute) => attribute.name === name)?.value;
  const kept = body.attrs.filter((a) => ['class', 'dir', 'lang'].includes(a.name));
  if (suspicious) return kept;
  const [back, text] = [value('bgcolor'), value('text')];
  const style = [
    ...(back && COLOUR.test(back) ? [`background-color:${back}`] : []),
    ...(text && COLOUR.test(text) ? [`color:${text}`] : []),
    ...(value('style') ? [value('style')] : []),
  ].join(';');
  return style ? [{ name: 'style', value: style }, ...kept] : kept;
}

/**
 * A mail's HTML made fit to stand under somebody's own words. Nothing of it can restyle,
 * hide or cover them: its style sheets and everything that speaks for a whole document go,
 * and its body is shut in a box. Of a suspicious one the styling and whatever it would
 * fetch go as well.
 */
export function forwarded(html: string, suspicious: boolean): string {
  const document = parse(html, { scriptingEnabled: false });
  const gone = new Set<Node>();
  let body: Element | undefined;
  for (const node of walk(document)) {
    // A comment can hold styles that some readers obey.
    if (node.nodeName === '#comment') gone.add(node);
    if (!isElement(node)) continue;
    if (node.tagName === 'body') body ??= node;
    if (DOCUMENT_WIDE.has(node.tagName)) gone.add(node);
    if (suspicious) {
      node.attrs = node.attrs.filter(
        (a) => !FETCHES.has(a.name) && (a.name !== 'src' || EMBEDDED.test(a.value)),
      );
    }
  }
  if (!body) return '';
  const parents = new Set([...gone].flatMap((n) => ('parentNode' in n ? [n.parentNode] : [])));
  for (const parent of parents) {
    if (parent) parent.childNodes = parent.childNodes.filter((child) => !gone.has(child));
  }
  body.attrs = ofBody(body, suspicious);
  body.tagName = 'div';
  body.nodeName = 'div';
  return `<div style="${OWN_BOX}">${serializeOuter(body)}</div>`;
}

const REMOTE_PICTURE = /^(https?:)?\/\//i;
const MOST_PICTURES_ELSEWHERE = 500;
const LONGEST_PICTURE_ADDRESS = 4096;

/** The addresses elsewhere that the pictures of the HTML name, each once, as they are written. */
export function remotePictures(html: string): string[] {
  const found = new Set<string>();
  for (const node of walk(parse(html, { scriptingEnabled: false }))) {
    if (!isElement(node) || node.tagName !== 'img') continue;
    const source = node.attrs.find((attribute) => attribute.name === 'src')?.value.trim();
    if (source && source.length <= LONGEST_PICTURE_ADDRESS && REMOTE_PICTURE.test(source)) {
      found.add(source);
    }
    if (found.size === MOST_PICTURES_ELSEWHERE) break;
  }
  return [...found];
}
