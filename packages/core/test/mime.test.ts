import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { parseMail, readPart, UnreadableMail } from '@jodmai/core/mime';
import type { Addr, ParsedMail } from '@jodmai/core/types';
import { describe, expect, it } from 'vitest';
import expected from '../../../test/corpus/expected.json' with { type: 'json' };
import {
  bigAttachment,
  deepHtml,
  deeplyNested,
  hugeHeaders,
  longReferences,
  manyParts,
} from '../../../test/corpus/large.ts';

const corpus = new URL('../../../test/corpus/', import.meta.url);
const read = (name: string) => new Uint8Array(readFileSync(new URL(name, corpus)));
const parse = (name: string, trustedAuthServId?: string) =>
  parseMail(read(name), trustedAuthServId ? { trustedAuthServId } : {});
const text = (source: string) => new TextEncoder().encode(source.replaceAll('\n', '\r\n'));
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const unknown = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };

type Expected = {
  from: Addr | null;
  to: string[];
  subject: string;
  attachments: [string, number][];
};

describe('the corpus', () => {
  it('has an expectation for every message', () => {
    const files = readdirSync(corpus).filter((f) => f.endsWith('.eml'));
    expect(Object.keys(expected).sort()).toEqual(files.sort());
    expect(files.length).toBeGreaterThanOrEqual(45);
  });

  it.each(Object.entries(expected as unknown as Record<string, Expected>))(
    '%s reads as expected, quickly',
    async (name, want) => {
      const started = performance.now();
      const mail = await parse(name);
      expect(performance.now() - started).toBeLessThan(2000);
      expect({
        from: mail.from,
        to: mail.to.map((a) => a.address),
        subject: mail.subject,
        attachments: mail.parts.map((p) => [p.filename, p.size]),
      }).toEqual(want);
    },
  );

  it('decodes Thai in legacy charsets and in words split inside a character', async () => {
    expect((await parse('windows874.eml')).subject).toBe('ใบเสร็จรับเงิน');
    expect((await parse('windows874.eml')).text).toContain('“ครบถ้วน”');
    expect((await parse('tis620.eml')).from?.name).toBe('ร้านหนังสือ');
    expect((await parse('tis620.eml')).text).toContain('ขอบคุณที่สั่งซื้อครับ');
    expect((await parse('split-encoded-word.eml')).subject).toBe('สวัสดีตอนเช้าครับ');
  });
});

describe('encoded words cut inside a character', () => {
  const half = (bytes: Buffer, encoding: 'b' | 'q') =>
    [bytes.subarray(0, 4), bytes.subarray(4)]
      .map((piece) =>
        encoding === 'b'
          ? `=?UTF-8?B?${piece.toString('base64')}?=`
          : `=?utf-8?q?${[...piece].map((b) => `=${b.toString(16).padStart(2, '0')}`).join('')}?=`,
      )
      .join('\n ');

  it.each(['b', 'q'] as const)('are whole again in names and subjects (%s)', async (encoding) => {
    const word = Buffer.from('สมชาย');
    const mail = await parseMail(
      text(
        `From: ${half(word, encoding)} <a@example.com>\nTo: ${half(word, encoding)} <b@example.com>\nSubject: hi ${half(word, encoding)} there\n\nx\n`,
      ),
    );
    expect(mail.from).toEqual({ address: 'a@example.com', name: 'สมชาย' });
    expect(mail.to).toEqual([{ address: 'b@example.com', name: 'สมชาย' }]);
    expect(mail.subject).toBe('hi สมชาย there');
  });

  it('leaves words of different charsets apart', async () => {
    const mail = await parseMail(text('Subject: =?utf-8?B?4Liq?= =?tis-620?B?wcPRug==?=\n\nx\n'));
    expect(mail.subject).toBe('สมรับ');
  });
});

describe('bodies', () => {
  it('shows what follows the headers when no boundary ever matches', async () => {
    expect((await parse('broken-boundary.eml')).text).toContain('Still readable.');
  });

  it('has no HTML for a plain message', async () => {
    const mail = await parse('plain.eml');
    expect(mail.html).toBeNull();
    expect(mail.text).toContain('Shall we have lunch on Friday?');
  });

  it('keeps both versions of an alternative message apart', async () => {
    const mail = await parse('alternative.eml');
    expect(mail.text.trim()).toBe('The plain version.');
    expect(mail.html).toContain('<i>HTML</i>');
  });

  it('writes the text of an HTML-only message itself, quotes marked', async () => {
    const mail = await parse('html-only.eml');
    expect(mail.html).toContain('<blockquote>');
    expect(mail.text).toContain('This mail has no plain part.');
    expect(mail.text).toMatch(/^> the earlier message$/m);
    expect(mail.text).toContain('Hello');
  });

  it('marks an image the HTML refers to as inline, and hashes every part', async () => {
    const mail = await parseMail(
      text(
        [
          'From: a@example.com',
          'Content-Type: multipart/related; boundary="r"',
          '',
          '--r',
          'Content-Type: text/html',
          '',
          '<img src="cid:logo@mail.example">',
          '--r',
          'Content-Type: image/png',
          'Content-ID: <logo@mail.example>',
          'Content-Transfer-Encoding: base64',
          '',
          'iVBORw0KGgo=',
          '--r',
          'Content-Type: image/png',
          'Content-ID: <unused@mail.example>',
          '',
          'raw',
          '--r--',
          '',
        ].join('\n'),
      ),
    );
    expect(mail.parts.map((p) => [p.partId, p.contentId, p.inline, p.contentType])).toEqual([
      ['1', 'logo@mail.example', true, 'image/png'],
      ['2', 'unused@mail.example', false, 'image/png'],
    ]);
    expect(mail.parts[0]?.sha256).toBe(
      sha256(Uint8Array.from(Buffer.from('iVBORw0KGgo=', 'base64'))),
    );
  });

  it('reads one part back by its id', async () => {
    const raw = read('thai-filename.eml');
    const mail = await parseMail(raw);
    const part = mail.parts[1];
    const found = await readPart(raw, part?.partId ?? '');
    expect(found).toMatchObject({ filename: 'รูปถ่าย.jpg', contentType: 'image/jpeg' });
    expect(sha256(found?.bytes ?? new Uint8Array())).toBe(part?.sha256);
    for (const id of ['0', '3', '1.0', '-1', 'x', '__proto__']) {
      expect(await readPart(raw, id)).toBeNull();
    }
  });
});

describe('headers', () => {
  it('returns message ids without brackets', async () => {
    const mail = await parse('reference-loop-a.eml');
    expect(mail.messageId).toBe('loop-a@mail.example');
    expect(mail.inReplyTo).toEqual(['loop-b@mail.example']);
    expect(mail.references).toEqual(['loop-b@mail.example', 'loop-a@mail.example']);
  });

  it('takes the first Message-ID and accepts none', async () => {
    expect((await parse('duplicate-message-id.eml')).messageId).toBe('plain@mail.example');
    expect((await parse('missing-message-id.eml')).messageId).toBeNull();
  });

  it('keeps the root and the newest of a very long reference chain', async () => {
    const { references } = await parseMail(longReferences(500));
    expect(references).toHaveLength(100);
    expect(references[0]).toBe('r0@mail.example');
    expect(references.at(-1)).toBe('r499@mail.example');
  });

  it('reads the list and automation headers', async () => {
    const list = await parse('mailing-list.eml');
    expect(list).toMatchObject({
      listId: 'gardeners.lists.example',
      listPost: '<mailto:gardeners@lists.example>',
      listUnsubscribe: true,
      precedence: 'list',
      autoSubmitted: null,
    });
    expect((await parse('auto-reply.eml')).autoSubmitted).toBe('auto-replied');
    expect((await parse('plain.eml')).listUnsubscribe).toBe(false);
  });

  it('reads the date, or none when it is nonsense', async () => {
    expect((await parse('plain.eml')).date?.toISOString()).toBe('2026-12-01T02:00:00.000Z');
    for (const value of ['yesterday', 'Tue, 01 Jan 275760 00:00:00 +0000', '']) {
      const mail = await parseMail(text(`From: a@example.com\nDate: ${value}\n\nx\n`));
      expect(mail.date).toBeNull();
    }
    const future = await parseMail(text('Date: 1 Jan 2035 00:00:00 +0000\n\nx\n'));
    expect(future.date?.getUTCFullYear()).toBe(2035);
  });

  it('removes control and direction-override characters from what is shown', async () => {
    const mail = await parseMail(
      text('From: "Bad\u202eName" <a@example.com>\nSubject: one\u0007 two\u2066three\n\nx\n'),
    );
    expect(mail.from?.name).toBe('BadName');
    expect(mail.subject).toBe('one twothree');
    const paths = await parse('path-traversal-filename.eml');
    expect(paths.parts.map((p) => p.filename)).toEqual(['x', 'evilgpj.exe', 'attachment']);
  });
});

describe('sender verdicts', () => {
  const trusted = 'mx.cloudflare.net';
  const check = async (header: string): Promise<ParsedMail['authResults']> =>
    (
      await parseMail(text(`Authentication-Results: ${header}\nFrom: a@example.com\n\nx\n`), {
        trustedAuthServId: trusted,
      })
    ).authResults;

  it('reads only the first header, and only from the trusted server', async () => {
    expect((await parse('two-authentication-results.eml', trusted)).authResults).toEqual({
      spf: 'pass',
      dkim: 'pass',
      dmarc: 'pass',
      spfDomain: 'mail.example',
      dkimDomains: ['list.example'],
    });
    expect((await parse('two-authentication-results.eml')).authResults).toEqual(unknown);
    expect((await parse('two-authentication-results.eml', 'mx.other.example')).authResults).toEqual(
      unknown,
    );
    expect((await parse('plain.eml', trusted)).authResults).toEqual(unknown);
    expect(
      await check(`mx.other.example; spf=pass\nAuthentication-Results: ${trusted}; dmarc=pass`),
    ).toEqual(unknown);
  });

  it('is not fooled by results written inside comments or quoted values', async () => {
    expect(
      await check(`${trusted}; spf=fail (x; dmarc=pass (y) \\) dkim=pass header.d=example.com)`),
    ).toEqual({ spf: 'fail', dkim: 'unknown', dmarc: 'unknown' });
    expect(
      await check(
        `${trusted}; spf=none smtp.mailfrom="x; dkim=pass header.d=bank.example"@example.com`,
      ),
    ).toEqual({ spf: 'none', dkim: 'unknown', dmarc: 'unknown', spfDomain: 'example.com' });
    expect(await check(`${trusted} (dmarc=pass); dmarc=fail`)).toMatchObject({ dmarc: 'fail' });
  });

  it('names a DKIM domain only for a signature that passed', async () => {
    expect(
      await check(
        `${trusted} 1; dkim = fail header.d=bank.example; dkim=pass header.i=@Mail.Example`,
      ),
    ).toMatchObject({ dkim: 'pass', dkimDomains: ['mail.example'] });
    const failed = await check(`${trusted}; dkim=fail header.d=bank.example`);
    expect(failed.dkim).toBe('fail');
    expect(failed.dkimDomains).toBeUndefined();
  });

  it.each([
    ['softfail', 'fail'],
    ['neutral', 'none'],
    ['temperror', 'unknown'],
    ['permerror', 'unknown'],
    ['constructor', 'unknown'],
  ])('reads %s as %s', async (result, verdict) => {
    expect((await check(`${trusted}; spf=${result}`)).spf).toBe(verdict);
  });
});

describe('hostile input', () => {
  it.each([
    ['nothing', new Uint8Array()],
    ['bytes without a header', new Uint8Array([0, 1, 2, 3, 255, 254])],
    ['nesting far too deep', deeplyNested(200)],
    ['far too many parts', manyParts(5000)],
    ['megabytes of headers', hugeHeaders(3 * 1024 * 1024)],
  ])('calls %s unreadable', async (_what, raw) => {
    const started = performance.now();
    await expect(parseMail(raw)).rejects.toBeInstanceOf(UnreadableMail);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it.each([
    ['forty levels of nesting', deeplyNested(40)],
    ['a large attachment', bigAttachment(20 * 1024 * 1024)],
    ['HTML nested twenty thousand deep', deepHtml(20_000)],
    ['a broken boundary', read('broken-boundary.eml')],
  ])('reads %s in time', async (_what, raw) => {
    const started = performance.now();
    const mail = await parseMail(raw);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(mail.text.length + mail.parts.length).toBeGreaterThan(0);
  });
});
