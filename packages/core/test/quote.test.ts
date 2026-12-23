import { splitText, visibleText } from '@jodmai/core/quote';
import { describe, expect, it } from 'vitest';

const seen = (text: string) => visibleText(text, splitText(text));

describe('splitText', () => {
  it.each([
    [
      'a quote with its attribution',
      'Yes.\n\nOn Tue, 1 Dec 2026, Ann <ann@example.com> wrote:\n> Lunch?\n> Friday?\n',
    ],
    [
      'a wrapped attribution',
      'Yes.\n\nOn Tue, 1 Dec 2026 at 09:00, Ann <ann@example.com>\nwrote:\n> Lunch?\n',
    ],
    ['the Thai attribution', 'Yes.\n\nเมื่อ 1 ธ.ค. 2569 สมหญิง เขียนว่า:\n> กินข้าวไหม\n'],
    ['a bare quote block', 'Yes.\n\n> Lunch?\n>\n> Friday?\n'],
    [
      'an original-message marker',
      'Yes.\n\n-----Original Message-----\nFrom: Ann\nSubject: Lunch\n\nLunch?\n',
    ],
    [
      'a header block',
      'Yes.\n\nFrom: Ann <ann@example.com>\nSent: Tuesday, 1 December 2026 09:00\nTo: me@example.org\nSubject: Lunch\n\nLunch?\n',
    ],
    [
      'a Thai header block under a rule',
      'Yes.\n\n________________________________\nจาก: สมหญิง\nส่ง: 1 ธันวาคม 2569\nถึง: ฉัน\nเรื่อง: ข้าว\n\nกินไหม\n',
    ],
    ['quoted text then a signature', 'Yes.\n\n> Lunch?\n\n-- \nAnn\n'],
    ['a signature then the quoted thread', 'Yes.\n\n-- \nAnn\n\nOn Monday Bo wrote:\n> Lunch?\n'],
  ])('cuts %s', (_what, text) => {
    expect(seen(text)).toBe('Yes.');
  });

  it.each([
    ['interleaved replies', '> Lunch?\nYes.\n> Friday?\nNo, Monday.\n'],
    ['replies between quotes and a quoted tail', '> Lunch?\nYes.\n> Friday?\n> Saturday?\n'],
    ['a mail that is only a quote', 'On Monday Bo wrote:\n> Lunch?\n'],
    ['only a header block', '-----Original Message-----\nFrom: Ann\n\nLunch?\n'],
    ['a sentence that ends with wrote', 'Here is what she wrote:\n\nLunch on Friday.\n'],
    ['a line that starts with From', 'From Monday: new hours.\nTo be clear, we open at nine.\n'],
  ])('leaves %s whole', (_what, text) => {
    expect(splitText(text).quoteStart).toBeNull();
  });

  it('marks the signature by its separator line', () => {
    const text = 'See you.\n\n-- \nAnn Arin\nBangkok\n';
    expect(splitText(text)).toEqual({ quoteStart: null, signatureStart: text.indexOf('-- ') });
    expect(seen(text)).toBe('See you.');
    expect(splitText('a\n--\nb\n').signatureStart).toBeNull();
  });

  it('trims nothing when nothing would be left', () => {
    const text = '-- \nAnn\n';
    expect(visibleText(text, splitText(text))).toBe(text);
  });
});
