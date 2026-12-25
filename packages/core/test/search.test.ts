import { parseQuery, searchable } from '@jodmai/core/search';
import { describe, expect, it } from 'vitest';

const nothing = {
  words: [],
  from: [],
  to: [],
  subject: [],
  label: [],
  attachment: false,
  unread: false,
  before: null,
  after: null,
  in: 'mail',
};

describe('what a search asks for', () => {
  it('takes words and quoted phrases, each to be found', () => {
    expect(parseQuery('  nan  "new year"  มะม่วง ')).toEqual({
      ...nothing,
      words: ['nan', 'new year', 'มะม่วง'],
    });
    expect(parseQuery('"never closed')).toEqual({ ...nothing, words: ['never closed'] });
    expect(parseQuery('')).toEqual(nothing);
  });

  it('reads each operator', () => {
    expect(
      parseQuery(
        'from:noi TO:"Ann Lee" subject:trip label:travel has:attachment is:unread ' +
          'before:2026-12-24 after:2026-12-01',
      ),
    ).toEqual({
      ...nothing,
      from: ['noi'],
      to: ['Ann Lee'],
      subject: ['trip'],
      label: ['travel'],
      attachment: true,
      unread: true,
      before: '2026-12-24',
      after: '2026-12-01',
    });
    expect(parseQuery('in:spam').in).toBe('spam');
    expect(parseQuery('in:junk').in).toBe('spam');
    expect(parseQuery('in:trash').in).toBe('bin');
    expect(parseQuery('in:anywhere').in).toBe('anywhere');
  });

  it('keeps as words what is no operator, and drops one not yet filled in', () => {
    expect(parseQuery('at:10 has:wings is:grumpy before:tuesday 100% a_b in:drafts')).toEqual({
      ...nothing,
      words: ['at:10', 'has:wings', 'is:grumpy', 'before:tuesday', '100%', 'a_b', 'in:drafts'],
    });
    expect(parseQuery('from: nan')).toEqual({ ...nothing, words: ['nan'] });
    // A day that is not on the calendar is not a date.
    expect(parseQuery('after:2026-02-30').after).toBeNull();
  });

  it('asks no more than a search can bear', () => {
    const long = parseQuery(`${'x '.repeat(100)}${'y'.repeat(1_000)}`);
    expect(long.words.length).toBeLessThanOrEqual(20);
    expect(Math.max(...parseQuery('y'.repeat(1_000)).words.map((w) => w.length))).toBe(200);
  });
});

describe('how text is compared', () => {
  it('ignores what cannot be seen and how an accent was typed', () => {
    // A zero-width space between Thai words, a soft hyphen, and a decomposed é.
    expect(searchable('ต้น\u200bมะม่วง cafe\u0301 un\u00adder')).toBe('ต้นมะม่วง café under');
    expect(parseQuery('cafe\u0301 ต้น\u200bมะ').words).toEqual(['café', 'ต้นมะ']);
  });
});
