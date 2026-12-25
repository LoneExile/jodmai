import { readFileSync } from 'node:fs';
import { MailTooComplex, parseMail, UnreadableMail } from '@jodmai/core/mime';
import { afterEach, describe, expect, it } from 'vitest';
import { deeplyNested } from '../../../../test/corpus/large.ts';
import { createMailReader, type MailReader } from '../../src/mail/reader.ts';

const corpus = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../../test/corpus/${name}`, import.meta.url)));
const text = (source: string) => new TextEncoder().encode(source);

const big = (lines: number) =>
  text(`Subject: big\r\n\r\n${'some words on a line\r\n'.repeat(lines)}`);
/** Over half a second of work and tens of megabytes of text. */
const heavy = big(1_000_000);

let reader: MailReader | undefined;
const open = (options?: Parameters<typeof createMailReader>[0]) => {
  reader = createMailReader(options);
  return reader;
};
afterEach(async () => {
  await reader?.close();
});

describe('reading mail in a thread of its own', () => {
  it('reads a message, its headers and one attachment like the parser does', async () => {
    const mail = corpus('thai-filename.eml');
    const { parse, headers, part } = open();
    expect(await parse(mail)).toEqual(await parseMail(mail));
    expect((await headers(mail)).subject).toBe('Thai file names');
    let loads = 0;
    const load = async () => {
      loads++;
      return mail;
    };
    const found = await part('a', load, '2');
    expect(found).toMatchObject({ filename: 'รูปถ่าย.jpg', contentType: 'image/jpeg' });
    expect(found?.bytes.length).toBeGreaterThan(0);
    // The mail just read is not loaded again, whichever of its parts is asked for.
    expect((await part('a', load, '2'))?.bytes).toEqual(found?.bytes);
    expect(await part('a', load, '9')).toBeNull();
    expect(loads).toBe(1);
    expect(await part('b', async () => corpus('plain.eml'), '1')).toBeNull();
    expect((await part('a', load, '2'))?.filename).toBe('รูปถ่าย.jpg');
    expect(loads).toBe(2);
    const trusted = await parse(corpus('two-authentication-results.eml'), 'mx.cloudflare.net');
    expect(trusted.authResults.dmarc).toBe('pass');
  });

  it('passes on whether a message is unreadable or too complex', async () => {
    const { parse } = open();
    const unreadable = await parse(new Uint8Array([1, 2, 3])).catch((error) => error);
    expect(unreadable).toBeInstanceOf(UnreadableMail);
    expect(unreadable).not.toBeInstanceOf(MailTooComplex);
    await expect(parse(deeplyNested(200))).rejects.toBeInstanceOf(MailTooComplex);
    // Several at once are answered each with its own.
    const [a, b] = await Promise.all([parse(corpus('plain.eml')), parse(corpus('newsletter.eml'))]);
    expect([a.subject, b.subject]).toEqual(['Lunch on Friday', 'Issue 42']);
  });

  it('gives up on a message at the deadline, and reads the next one', async () => {
    // Room for a new thread to start on a busy machine, and less than the work takes.
    const { parse } = open({ deadlineMs: 700 });
    await expect(parse(big(2_000_000))).rejects.toThrow(MailTooComplex);
    expect((await parse(corpus('plain.eml'))).subject).toBe('Lunch on Friday');
  });

  // A thread run to its limit takes seconds on a busy machine.
  it('gives up on a message that needs too much memory, and reads the next one', {
    timeout: 30_000,
  }, async () => {
    const { parse } = open({ memoryMb: 32 });
    await expect(parse(heavy)).rejects.toThrow(MailTooComplex);
    expect((await parse(corpus('plain.eml'))).subject).toBe('Lunch on Friday');
  });

  it('leaves the server free while it reads', async () => {
    const { parse } = open();
    await parse(corpus('plain.eml'));
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    const started = performance.now();
    await parse(heavy);
    const elapsed = performance.now() - started;
    clearInterval(timer);
    // A blocked event loop would have ticked once at most.
    expect(ticks).toBeGreaterThan(elapsed / 40);
  });
});
