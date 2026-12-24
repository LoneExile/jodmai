import { readShown } from '@jodmai/core/shown';
import { describe, expect, it } from 'vitest';

const tooComplex = (html: string) => readShown(html).tooComplex;

describe('readShown: what would hold up a page', () => {
  it('lets a long newsletter through, with the pictures written into it', () => {
    expect(tooComplex('<table><tr><td>cell</td></tr></table>'.repeat(3_000))).toBe(false);
    expect(tooComplex(`<img src="data:image/png;base64,${'A'.repeat(3_000_000)}">`)).toBe(false);
    expect(tooComplex(' '.repeat(2_100_000))).toBe(true);
    expect(tooComplex(null as unknown as string)).toBe(false);
  });

  it('counts the elements a browser builds, not the tags written', () => {
    expect(tooComplex('<b>'.repeat(30_001))).toBe(true);
    // An end tag with nothing open makes an element of its own.
    expect(tooComplex(`a${'</p>'.repeat(31_000)}`)).toBe(true);
    expect(tooComplex(`a${'</br>'.repeat(31_000)}`)).toBe(true);
    // Formatting left open is opened again in every paragraph after it.
    const open = Array.from({ length: 300 }, (_, i) => `<b id=${i}>`).join('');
    expect(tooComplex(`<p>${open}</p>${'<p>x</p>'.repeat(3_000)}`)).toBe(true);
    expect(tooComplex('<!---->'.repeat(30_001))).toBe(true);
  });

  it('stops nesting deeper than any mail program writes', () => {
    const nest = (depth: number) => `${'<div>'.repeat(depth)}x${'</div>'.repeat(depth)}`;
    expect(tooComplex(nest(100))).toBe(false);
    expect(tooComplex(nest(121))).toBe(true);
    expect(tooComplex('<ruby>'.repeat(250))).toBe(true);
  });

  it('counts the text a browser would break into lines, not style sheets or indentation', () => {
    expect(tooComplex(`<p>${'ก'.repeat(79_000)}</p>`)).toBe(false);
    expect(tooComplex(`<p>${'ก'.repeat(81_000)}</p>`)).toBe(true);
    expect(tooComplex(`<style>${'p{color:red}'.repeat(10_000)}</style><p>x</p>`)).toBe(false);
    expect(tooComplex(`<p>x</p>${'        \t\t      '.repeat(10_000)}<p>y</p>`)).toBe(false);
  });

  it('counts every space and line where they are shown as written', () => {
    for (const element of ['pre', 'listing', 'plaintext', 'xmp']) {
      expect(tooComplex(`<${element}><b>x</b>${'\n'.repeat(90_000)}`), element).toBe(true);
    }
    expect(tooComplex(`<pre>x</pre><div>${'\n'.repeat(90_000)}</div>`)).toBe(false);
  });

  it('stops attributes and class lists longer than any mail program writes', () => {
    const attributes = (count: number) =>
      `<p ${Array.from({ length: count }, (_, i) => `a${i}`).join(' ')}>x</p>`;
    expect(tooComplex(attributes(100))).toBe(false);
    expect(tooComplex(attributes(101))).toBe(true);
    // A value is not another attribute, however it is written.
    expect(tooComplex(`<td ${'width="1 2 3" height=4 nowrap '.repeat(30)}>x</td>`)).toBe(false);
    // Nor do many elements with many between them go by.
    expect(tooComplex(attributes(90).repeat(1_000))).toBe(false);
    expect(tooComplex(attributes(90).repeat(2_000))).toBe(true);
    const classes = (count: number) => `<p class="${'c '.repeat(count)}">x</p>`;
    expect(tooComplex(classes(50))).toBe(false);
    expect(tooComplex(classes(51))).toBe(true);
  });
});

describe('readShown: styles that would crash a browser', () => {
  it('stops rules and functions nested deeper than anyone writes, in sheets and attributes', () => {
    const sheet = (depth: number) => `<style>${'a{'.repeat(depth)}${'}'.repeat(depth)}</style>`;
    expect(tooComplex(sheet(8))).toBe(false);
    expect(tooComplex(sheet(65))).toBe(true);
    // A closer of another kind closes nothing.
    expect(tooComplex(`<style>${'a{)'.repeat(65)}</style>`)).toBe(true);
    expect(tooComplex(`<p style="width:calc${'('.repeat(65)}">x</p>`)).toBe(true);
    // Side by side is not nested.
    expect(tooComplex(`<style>${'a{b:calc(1px)}'.repeat(500)}</style>`)).toBe(false);
  });
});

describe('readShown: the pictures of its own a body shows', () => {
  it('lists the sources of the pictures that stay when it is cleaned', () => {
    const html =
      '<p><img src="cid:a@x"></p><template><img src="cid:b@x"></template><!-- <img src="cid:c@x"> -->';
    expect(readShown(html).pictures).toEqual(['cid:a@x']);
  });

  it('lists none for a body that is not shown', () => {
    expect(readShown(`<img src="cid:a@x">${'<b>'.repeat(30_001)}`).pictures).toEqual([]);
  });
});
