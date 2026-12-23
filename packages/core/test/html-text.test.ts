import { htmlToText } from '@jodmai/core/html-text';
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
