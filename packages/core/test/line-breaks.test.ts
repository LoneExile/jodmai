import { BREAK, unspacedBreaker } from '@jodmai/core/line-breaks';
import { describe, expect, it } from 'vitest';

const pieces = (text: string) => text.split(BREAK).map((piece) => piece.length);

describe('unspacedBreaker', () => {
  it('leaves text as written where it can be broken often enough', () => {
    const spaced = unspacedBreaker();
    const text = `${'word '.repeat(500)}${`${'ก'.repeat(200)}\n`.repeat(3)}${'a'.repeat(30)}`;
    expect(spaced(text)).toBe(text);
  });

  it('marks places to break in a longer run', () => {
    // An address, and letters between dots.
    for (const letters of ['https://example.com/a1b2', 'a.']) {
      const run = letters.repeat(5).slice(0, 10).repeat(7);
      const written = unspacedBreaker()(run);
      expect(pieces(written)).toEqual([30, 30, 10]);
      expect(written.replaceAll(BREAK, '')).toBe(run);
    }
  });

  it('breaks Thai, Lao, Burmese and Khmer only in runs far longer than their phrases', () => {
    for (const letter of ['ก', 'ກ', 'က', 'ក']) {
      expect(pieces(unspacedBreaker()(letter.repeat(500)))).toEqual([200, 200, 100]);
    }
  });

  it('breaks words held together by no-break spaces between them, never inside one', () => {
    for (const space of ['\u00a0', '\u202f']) {
      const text = 'Please check that the invoice we have sent you is correct.'.replaceAll(
        ' ',
        space,
      );
      const written = unspacedBreaker()(text).split(BREAK);
      expect(written.join('')).toBe(text);
      expect(written.length).toBeGreaterThan(1);
      for (const [i, piece] of written.entries()) {
        expect(piece.length).toBeLessThanOrEqual(30);
        if (i < written.length - 1) expect(piece.endsWith(space)).toBe(true);
      }
    }
  });

  it('adds no break to Thai or Chinese that has figures or Latin among its words', () => {
    for (const text of [
      'ราคารวมทั้งหมด100บาทชำระภายในวันนี้'.repeat(3),
      '注文番号は12345です。'.repeat(9),
    ]) {
      expect(unspacedBreaker()(text)).toBe(text);
    }
  });

  it('marks places in a long run that has a letter of another script here and there', () => {
    expect(pieces(unspacedBreaker()('aก'.repeat(45)))).toEqual([30, 30, 30]);
  });

  it('never cuts what is read as one letter', () => {
    for (const one of ['😀', '👨‍👩‍👧', '🇹🇭', 'é', 'กิ้']) {
      const run = `x${one.repeat(300)}`;
      for (const piece of unspacedBreaker()(run).split(BREAK)) {
        expect(piece.replace(/^x/, '').replaceAll(one, ''), one).toBe('');
      }
    }
  });

  it('takes soft hyphens out', () => {
    expect(unspacedBreaker()('hy\u00adphen\u00adation')).toBe('hyphenation');
  });

  it('counts a run on through the pieces it is written in', () => {
    const next = unspacedBreaker();
    expect(next('a'.repeat(20))).toBe('a'.repeat(20));
    expect(next('')).toBe('');
    expect(pieces(next('a'.repeat(20)))).toEqual([10, 10]);
    // A space ends the run.
    expect(next(` ${'a'.repeat(30)}`)).toBe(` ${'a'.repeat(30)}`);
  });
});
