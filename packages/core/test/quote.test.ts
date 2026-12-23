import { splitText, visibleText } from '@jodmai/core/quote';
import { describe, expect, it } from 'vitest';

const seen = (text: string, subject = 'Re: Lunch') => visibleText(text, splitText(text, subject));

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
    [
      'a Thai attribution wrapped after ในวันที่',
      'Yes.\n\nในวันที่ อ. 1 ธ.ค. 2026 เวลา 09:00 น. Ann <ann@example.com>\nเขียนว่า:\n> พรุ่งนี้ว่างไหม\n',
    ],
    ['an attribution that names an address', 'Yes.\n\nAnn <ann@example.com> wrote:\n> Lunch?\n'],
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
    [
      'a signature then the quoted thread',
      'Yes.\n\n-- \nAnn\n\nOn Mon, 1 Dec 2026, Bo wrote:\n> Lunch?\n',
    ],
  ])('cuts %s', (_what, text) => {
    expect(seen(text)).toBe('Yes.');
  });

  // Folding too little is untidy; folding too much hides mail.
  it.each([
    [
      'a forwarded message under a note',
      'FYI, please pay this.\n\n---------- Forwarded message ---------\nFrom: Shop <shop@example.com>\nDate: Tue\nSubject: Invoice\n\nAmount due 5,000.\n',
    ],
    [
      'a forwarded message under a signed note',
      'FYI\n\n-- \nAnn\n\n---------- Forwarded message ---------\nFrom: Shop\n\nAmount due.\n',
    ],
    [
      'a forwarded message with its own signature and quote',
      'FYI\n\n---------- ข้อความที่ส่งต่อ ---------\nFrom: Shop\n\nAmount due.\n-- \nShop\n\nOn Tue, 1 Dec 2026, Bo wrote:\n> When?\n',
    ],
    [
      'a forward under its own opening line',
      'See below.\n\nBegin forwarded message:\n\n> From: Shop <shop@example.com>\n> Subject: Invoice\n>\n> Amount due.\n',
    ],
    ['pasted lines at the end', 'Run this:\n\n> npm install\n> npm test\n'],
    ['a quote nobody is named for', 'Hi.\n\nHere is what she wrote:\n\n> Lunch on Friday.\n'],
    ['an attribution without a date or address', 'Yes.\n\nOn the fridge she wrote:\n> Milk\n'],
    [
      'a Thai memo the sender wrote',
      'เรียนทุกคน\n\nจาก: ฝ่ายบุคคล\nวันที่: 1 ธ.ค.\nเรื่อง: วันหยุด\n\nบริษัทหยุดวันศุกร์นี้\n',
    ],
    [
      'header lines without a subject',
      'Note.\n\nFrom: Ann <ann@example.com>\nDate: Friday\nTo: everyone\n\nAll are welcome.\n',
    ],
    [
      'an original-message line with no header under it',
      'Please read.\n-----Original Message-----\nThe account is frozen.\n',
    ],
    ['a quote with the answer below it', 'On Tue, 1 Dec 2026, Ann wrote:\n> Lunch?\n\nAt noon.\n'],
  ])('leaves %s in view', (_what, text) => {
    expect(splitText(text).quoteStart).toBeNull();
    expect(seen(text)).toContain(text.trimEnd().split('\n').at(-1) as string);
  });

  // Some mail programs copy the same header block into a reply and into a forward.
  it('folds a header block only in a reply', () => {
    const text =
      'FYI\n\nFrom: Ann <ann@example.com>\nSent: Tuesday\nTo: me@example.org\nSubject: Lunch\n\nLunch?\n';
    for (const subject of ['', 'Lunch', '[team] FW: Lunch', 'TR: Lunch', 'WG: Lunch']) {
      expect(splitText(text, subject).quoteStart, subject).toBeNull();
    }
    for (const subject of ['Re: Lunch', '[team] RE: Lunch', 'ตอบกลับ: Lunch', 'AW: Lunch']) {
      expect(splitText(text, subject).quoteStart, subject).toBe(text.indexOf('From:'));
    }
  });

  it('folds nothing of a message forwarded by its subject', () => {
    const text =
      'FYI\n\n-- \nAnn\n\nFrom: Shop <shop@example.com>\nSent: Tuesday\nTo: me@example.org\nSubject: Invoice\n\nAmount due.\n';
    for (const subject of ['FW: Invoice', 'Fwd: Invoice', 'ส่งต่อ: Invoice']) {
      expect(splitText(text, subject)).toEqual({ quoteStart: null, signatureStart: null });
    }
    expect(seen(text)).toBe('FYI');
    expect(splitText(text, 'Re: Fwd: Invoice').quoteStart).toBe(text.indexOf('From:'));
  });

  it('cuts the signature under a quote nobody is named for, and keeps the quote', () => {
    expect(seen('Yes.\n\n> Lunch?\n\n-- \nAnn\n')).toBe('Yes.\n\n> Lunch?');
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
