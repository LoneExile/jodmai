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
    const source =
      'From x\r\nSubject: one\r\n\r\nbody\r\n\r\nFrom y Tue Dec  1 09:00:00 2026\r\nSubject: two';
    expect(await split(source)).toEqual(['Subject: one\r\n\r\nbody\r\n', 'Subject: two']);
  });

  it('yields nothing for an empty file and refuses a file that is not an mbox', async () => {
    expect(await split('')).toEqual([]);
    await expect(split('Subject: a single mail\n\nbody\n')).rejects.toThrow(/mbox/);
  });
});

describe('splitMbox on hostile archives', () => {
  it('keeps a last line of one byte', async () => {
    expect(await split('From x\nSubject: s\n\nlast line\n}')).toEqual([
      'Subject: s\n\nlast line\n}',
    ]);
  });
  it('keeps memory in proportion for millions of short lines', async () => {
    const source = Buffer.concat([
      Buffer.from('From x 2026\nSubject: s\n\n'),
      Buffer.alloc(5_000_000, '\n'),
    ]);
    const before = process.memoryUsage().heapUsed;
    let size = 0;
    for await (const message of splitMbox(chunks(source, 64 * 1024))) size += message.length;
    expect(size).toBeGreaterThan(4_999_000);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(100_000_000);
  });

  it('reads one huge line in time', async () => {
    const source = `From x 2026\n${'a'.repeat(4_000_000)}\n`;
    const started = performance.now();
    expect((await split(source, 4096))[0]).toHaveLength(4_000_001);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('keeps its own copy of chunks the reader reuses', async () => {
    const shared = Buffer.alloc(8);
    const source = Buffer.from(mbox, 'latin1');
    async function* reused() {
      for (let i = 0; i < source.length; i += 8) {
        const length = source.copy(shared, 0, i, i + 8);
        yield shared.subarray(0, length);
      }
    }
    const found: string[] = [];
    for await (const message of splitMbox(reused()))
      found.push(Buffer.from(message).toString('latin1'));
    expect(found).toHaveLength(2);
    expect(found[1]).toBe('Subject: two\n\nsecond\n');
  });

  it('reads past a byte order mark', async () => {
    expect(
      await split(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('From x\nA: b\n')])),
    ).toEqual(['A: b\n']);
  });
});

describe('where one mail ends and the next begins', () => {
  const from = 'From a@example.com Tue Dec  1 09:00:00 2026';
  const doubts = async (source: string, size = 5) => {
    const found: { message: number; line: number }[] = [];
    const messages: string[] = [];
    const bytes = Buffer.from(source, 'latin1');
    for await (const message of splitMbox(chunks(bytes, size), {
      doubt: (at) => found.push(at),
    })) {
      messages.push(Buffer.from(message).toString('latin1'));
    }
    return { messages, found };
  };

  it.each(['\n', '\r\n'])(
    'is a dated From line with a header after it, blank line or not',
    async (end) => {
      const source = [from, 'Subject: one', '', 'x', from, 'Subject: two', '', 'y', ''].join(end);
      for (const size of [1, 7, 4096]) {
        expect(await doubts(source, size)).toEqual({
          messages: [`Subject: one${end}${end}x${end}`, `Subject: two${end}${end}y${end}`],
          found: [],
        });
      }
    },
  );

  it('is not a sentence in a body that begins with From', async () => {
    const body = [
      from,
      'Subject: plan',
      '',
      'Hi,',
      '',
      'From now on we meet at noon.',
      'Bring the keys.',
      '',
    ];
    expect(await doubts(body.join('\n'))).toMatchObject({ found: [] });
    expect((await doubts(body.join('\n'))).messages).toHaveLength(1);
  });

  it.each([
    ['a date but no header after it', from, 'we meet at noon.'],
    ['a header after it but no date', 'From the office, about the keys', 'Note: bring them.'],
  ])('splits nothing and says so for %s', async (_what, line, next) => {
    const source = [from, 'Subject: one', '', 'x', '', line, next, ''].join('\n');
    const result = await doubts(source);
    expect(result.messages).toHaveLength(1);
    expect(result.found).toEqual([{ message: 1, line: 6 }]);
  });

  it('skips a byte order mark and blank lines before the first', async () => {
    for (const lead of ['\xef\xbb\xbf', '\n\r\n', '\xef\xbb\xbf\n']) {
      expect((await doubts(`${lead}${from}\nSubject: one\n\nx\n`)).messages).toEqual([
        'Subject: one\n\nx\n',
      ]);
    }
  });
});
