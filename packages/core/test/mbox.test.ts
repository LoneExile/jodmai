import { splitMbox } from '@jodmai/core/mbox';
import { describe, expect, it } from 'vitest';

async function* chunks(source: Uint8Array, size: number) {
  for (let i = 0; i < source.length; i += size) yield source.subarray(i, i + size);
}

async function split(source: string | Uint8Array, size = 7): Promise<string[]> {
  const bytes = typeof source === 'string' ? Buffer.from(source, 'latin1') : source;
  const found: string[] = [];
  for await (const message of splitMbox(chunks(bytes, size))) {
    found.push(Buffer.from(message).toString('latin1'));
  }
  return found;
}

const mbox = [
  'From a@example.com Tue Dec  1 09:00:00 2026',
  'Subject: one',
  '',
  '>From the start.',
  '>>From deeper.',
  'From here on, not after a blank line.',
  'caf\xe9',
  '',
  'From b@example.com Tue Dec  1 10:00:00 2026',
  'Subject: two',
  '',
  'second',
  '',
  '',
].join('\n');

describe('splitMbox', () => {
  it.each([1, 7, 4096])('splits and unquotes, fed %i bytes at a time', async (size) => {
    expect(await split(mbox, size)).toEqual([
      'Subject: one\n\nFrom the start.\n>From deeper.\nFrom here on, not after a blank line.\ncaf\xe9\n',
      'Subject: two\n\nsecond\n',
    ]);
  });

  it('keeps carriage returns, and a last line without an ending', async () => {
    expect(await split('From x\r\nSubject: one\r\n\r\nbody\r\n\r\nFrom y\r\nSubject: two')).toEqual(
      ['Subject: one\r\n\r\nbody\r\n', 'Subject: two'],
    );
  });

  it('yields nothing for an empty file and refuses a file that is not an mbox', async () => {
    expect(await split('')).toEqual([]);
    await expect(split('Subject: a single mail\n\nbody\n')).rejects.toThrow(/mbox/);
  });
});
