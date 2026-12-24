import { htmlToText, tooComplexToShow } from '@jodmai/core/html-text';
import { describe, expect, it } from 'vitest';

describe('htmlToText', () => {
  it('marks quoted blocks, also nested ones', () => {
    expect(
      htmlToText('<p>new</p><blockquote><p>old</p><blockquote>older</blockquote></blockquote>'),
    ).toBe('new\n\n> old\n> \n> > older');
  });

  it('keeps headings and thai as written and leaves out what is not text', () => {
    const html =
      '<style>.a{}</style><script>x()</script><h1>Title ครับ</h1><img src="https://example.com/p.png" alt="logo"><p>a <a href="https://example.com/long?x=1">link</a></p>';
    expect(htmlToText(html)).toBe('Title ครับ\n\na link');
  });

  it('does not wrap long lines', () => {
    const line = 'word '.repeat(60).trim();
    expect(htmlToText(`<p>${line}</p>`)).toBe(line);
  });
});

describe('tooComplexToShow', () => {
  it('lets a long newsletter through and stops what would hang a page', () => {
    expect(tooComplexToShow('<tr><td>cell</td></tr>'.repeat(5000))).toBe(false);
    expect(tooComplexToShow(`<img src="data:image/png;base64,${'A'.repeat(3_000_000)}">`)).toBe(
      false,
    );
    expect(tooComplexToShow('<b>'.repeat(30_001))).toBe(true);
    expect(tooComplexToShow(' '.repeat(5_000_001))).toBe(true);
  });

  it('counts the text a browser would break into lines, not style sheets or indentation', () => {
    expect(tooComplexToShow(`<p>${'ก'.repeat(79_000)}</p>`)).toBe(false);
    expect(tooComplexToShow(`<p>${'ก'.repeat(81_000)}</p>`)).toBe(true);
    expect(tooComplexToShow(`<style>${'p{color:red}'.repeat(10_000)}</style><p>x</p>`)).toBe(false);
    expect(tooComplexToShow(`<p>x</p>${'        \t\t      '.repeat(10_000)}<p>y</p>`)).toBe(false);
  });

  it('stops an element with more attributes than any mail program writes', () => {
    const attributes = (count: number) =>
      `<p ${Array.from({ length: count }, (_, i) => `a${i}`).join(' ')}>x</p>`;
    expect(tooComplexToShow(attributes(100))).toBe(false);
    expect(tooComplexToShow(attributes(101))).toBe(true);
    // A value is not another attribute, however it is written.
    const written = `<td ${'width="1 2 3" height=4 nowrap '.repeat(30)}>x</td>`;
    expect(tooComplexToShow(written)).toBe(false);
    // Nor do many elements with many between them go by.
    expect(tooComplexToShow(attributes(90).repeat(1_000))).toBe(false);
    expect(tooComplexToShow(attributes(90).repeat(2_000))).toBe(true);
  });

  it('counts comments among what the page has to walk', () => {
    expect(tooComplexToShow('<!---->'.repeat(30_001))).toBe(true);
    expect(tooComplexToShow(`<p>x</p>${'<!--[if x]>x<![endif]-->'.repeat(200)}`)).toBe(false);
  });
});

describe('htmlToText on elements left open', () => {
  it.each([
    ['<head><meta charset="utf-8"><div>Hello there</div>', 'Hello there'],
    ['<p>Before</p><svg/><p>Your order</p>', 'Before\n\nYour order'],
    ['<title/>Your order', 'Your order'],
    ['<style/>Your order', 'Your order'],
    ['<script />Your order', 'Your order'],
    ['<p>Before</p><object data="x"><p>fallback words</p></object>', 'Before\n\nfallback words'],
    ['<noscript>Shown in mail</noscript>', 'Shown in mail'],
    ['one<svg><p>two</p>', 'one\n\ntwo'],
    ['<html><head><title>no</title></head><body>yes</body></html>', 'yes'],
  ])('loses nothing in %j', (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });

  it('caps the quote marks of very deep quoting', () => {
    const out = htmlToText(`${'<blockquote>'.repeat(30)}deep`);
    expect(out).toBe(`${'> '.repeat(8)}deep`);
  });
});

describe('htmlToText on layouts and hostile markup', () => {
  it('keeps table cells and rows apart', () => {
    const html =
      '<table><tr><td>Your code is</td><td>483920</td></tr><tr><td>Total</td><td>1,200</td></tr></table>';
    expect(htmlToText(html)).toBe('Your code is 483920\nTotal 1,200');
  });

  it('marks list items and keeps preformatted lines', () => {
    expect(htmlToText('<ul><li>one</li><li>two</li></ul><pre>a  b\n c</pre>')).toBe(
      '* one\n* two\n\na  b\n c',
    );
  });

  it('decodes entities and keeps a lone angle bracket', () => {
    expect(htmlToText('<p>a &amp; b &lt;c&gt; 1 < 2 &nbsp;x</p>')).toBe('a & b <c> 1 < 2 x');
  });

  it('skips what is not text even when it holds markup or never closes', () => {
    expect(htmlToText('<head><title>t</title></head><body>x<!-- <p>no</p> -->y</body>')).toBe('xy');
    expect(htmlToText('a<style>p{}</STYLE>b<script>"</p>"</script>c')).toBe('abc');
    expect(htmlToText('a<!--never closed <p>b')).toBe('a');
    expect(htmlToText('<head><meta><body><p>seen</p>')).toBe('seen');
    expect(htmlToText('<p title="x > y" data-a=\'<b>\'>ok</p>')).toBe('ok');
  });

  const big = (unit: string, size = 2_000_000) => unit.repeat(Math.ceil(size / unit.length));
  it.each([
    ['unclosed bold', big('<b>')],
    ['unclosed list items', big('<ul><li>')],
    ['unclosed table cells', big('<table><tr><td>')],
    ['numbered from ten thousand', big('<ol type="i" start="10000"><li>x</li></ol>')],
    ['angle brackets', big('<')],
    ['open attribute quotes', big('<a href="')],
    ['equals signs', big('<a a= ')],
    ['ampersands', big('&')],
    [
      'deep quotes around preformatted lines',
      `${'<blockquote>'.repeat(99)}<pre>${'x\n'.repeat(900_000)}`,
    ],
    ['deep quotes around breaks', `${'<blockquote>'.repeat(99)}${'x<br>'.repeat(500_000)}`],
    ['unclosed skipped elements', big('<svg><template>')],
  ])('reads 2 MB of %s in time and without growing it', (_name, html) => {
    const started = performance.now();
    const out = htmlToText(html);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(out.length).toBeLessThanOrEqual(1_100_000);
  });
});
