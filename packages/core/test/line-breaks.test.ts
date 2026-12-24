import { unspacedBreaker } from '@jodmai/core/line-breaks';
import { describe, expect, it } from 'vitest';

const BREAK = '\u200b';
const pieces = (text: string) => text.split(BREAK).map((piece) => piece.length);

describe('unspacedBreaker', () => {
  it('leaves text as written where it can be broken often enough', () => {
    const spaced = unspacedBreaker();
    const text = `${'word '.repeat(500)}${`${'ก'.repeat(200)}\n`.repeat(3)}${'a'.repeat(500)}`;
    expect(spaced(text)).toBe(text);
  });

  it('adds a break nobody sees into a longer run', () => {
    // Letters, letters between dots, and letters held together by no-break spaces.
    for (const letters of ['a', 'a.', 'a\u00a0']) {
      const run = letters.repeat(1_200 / letters.length);
      const written = unspacedBreaker()(run);
      expect(pieces(written)).toEqual([500, 500, 200]);
      expect(written.replaceAll(BREAK, '')).toBe(run);
    }
  });

  it('breaks Thai, Lao, Burmese and Khmer more often, broken by dictionary as they are', () => {
    for (const letter of ['ก', 'ກ', 'က', 'ក']) {
      expect(pieces(unspacedBreaker()(letter.repeat(500)))).toEqual([200, 200, 100]);
    }
  });

  it('takes soft hyphens out', () => {
    expect(unspacedBreaker()('hy\u00adphen\u00adation')).toBe('hyphenation');
  });

  it('counts a run on through the pieces it is written in', () => {
    const next = unspacedBreaker();
    expect(next('a'.repeat(300))).toBe('a'.repeat(300));
    expect(next('')).toBe('');
    expect(pieces(next('a'.repeat(300)))).toEqual([200, 100]);
    // A space ends the run.
    expect(next(` ${'a'.repeat(500)}`)).toBe(` ${'a'.repeat(500)}`);
  });
});
