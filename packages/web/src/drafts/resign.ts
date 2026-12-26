/**
 * `resign` for formatted words: the blocks that read as the old address's signature give way to
 * the new one's.
 */
import { escapeHtml } from '@jodmai/core/reply';

/** What a block of the editor reads as, line ends for its breaks, spaces at their ends aside. */
function read(block: Element): string {
  const copy = block.cloneNode(true) as Element;
  for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
  return (copy.textContent ?? '').replace(/[^\S\n]+$/gm, '');
}

/** The first run of blocks that reads as the signature, or null. */
function signed(blocks: Element[], signature: string): Element[] | null {
  const wanted = `--\n${signature.replace(/[^\S\n]+$/gm, '')}`;
  for (let from = 0; from < blocks.length; from++) {
    let text = '';
    for (let to = from; to < blocks.length && wanted.startsWith(text); to++) {
      text += `${to > from ? '\n' : ''}${read(blocks[to] as Element)}`;
      if (text === wanted) return blocks.slice(from, to + 1);
    }
  }
  return null;
}

export function resignHtml(html: string, old: string, next: string, add: boolean): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const blocks = [...body.children];
  const block = body.ownerDocument.createElement('p');
  block.innerHTML = `-- <br>${next.split('\n').map(escapeHtml).join('<br>')}`;
  if (old) {
    const found = signed(blocks, old);
    if (!found) return html;
    if (next) found[0]?.before(block);
    for (const one of found) one.remove();
  } else if (next && add) {
    // Above what is quoted, and the line that introduces it. Only a quote that ends the mail
    // is that: one with his words under it is part of them.
    const last = blocks.findLast((one) => one.tagName === 'BLOCKQUOTE' || read(one).trim());
    const quote = last?.tagName === 'BLOCKQUOTE' ? last : null;
    const before = quote?.previousElementSibling ?? quote;
    const gap = body.ownerDocument.createElement('p');
    if (before) before.before(gap, block);
    else body.append(gap, block);
  } else return html;
  return body.innerHTML;
}
