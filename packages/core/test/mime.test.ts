import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import {
  listLeaving,
  MailTooComplex,
  parseHeaders,
  parseMail,
  readParts,
  UnreadableMail,
} from '@jodmai/core/mime';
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

  it('takes the words of a body too much to show from its HTML, not a shorter plain part', async () => {
    const mail = (html: string) =>
      parseMail(
        text(
          `Content-Type: multipart/alternative; boundary="a"\n\n--a\nContent-Type: text/plain\n\nView this message in your browser.\n--a\nContent-Type: text/html\n\n${html}\n--a--\n`,
        ),
      );
    const letter = '<p>The order has left the shop.</p>';
    expect((await mail(letter)).text.trim()).toBe('View this message in your browser.');
    const over = await mail(`${'<b></b>'.repeat(31_000)}${letter}`);
    expect(over.tooComplex).toBe(true);
    expect(over.text.trim()).toBe('The order has left the shop.');
  });

  it('writes the text of an HTML-only message itself, quotes marked', async () => {
    const mail = await parse('html-only.eml');
    expect(mail.html).toContain('<blockquote>');
    expect(mail.text).toContain('This mail has no plain part.');
    expect(mail.text).toMatch(/^> the earlier message$/m);
    expect(mail.text).toContain('Hello');
  });

  it('marks the picture the HTML shows, and hashes every part', async () => {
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
    expect(mail.parts.map((p) => [p.partId, p.contentId, p.placed, p.contentType])).toEqual([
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
    const found = (await readParts(raw)).get(part?.partId ?? '');
    expect(found).toMatchObject({ filename: 'รูปถ่าย.jpg', contentType: 'image/jpeg' });
    expect(sha256(found?.bytes ?? new Uint8Array())).toBe(part?.sha256);
    for (const id of ['0', '3', '1.0', '-1', 'x', '__proto__']) {
      expect((await readParts(raw)).get(id)).toBeUndefined();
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

  it('reads an id that is cited over and over once', async () => {
    const mail = await parseMail(
      text('References: <a@x.example> <b@x.example> <a@x.example> <a@x.example>\r\n\r\nbody'),
    );
    expect(mail.references).toEqual(['a@x.example', 'b@x.example']);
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
    ['HTML nested twenty thousand deep', deepHtml(20_000)],
    ['a broken boundary', read('broken-boundary.eml')],
  ])('reads %s in time', async (_what, raw) => {
    const started = performance.now();
    const mail = await parseMail(raw);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(mail.text.length + mail.parts.length).toBeGreaterThan(0);
  });

  it('reads a large attachment in time that grows only with its size', async () => {
    const took = async (bytes: number) => {
      const raw = bigAttachment(bytes);
      const started = performance.now();
      const mail = await parseMail(raw);
      const time = performance.now() - started;
      expect(mail.parts.length).toBeGreaterThan(0);
      return time;
    };
    // Eight times the size: about eight times as long on a machine of any speed, sixty-four
    // times if the work grew with the square of it.
    const eighth = await took(2.5 * 1024 * 1024);
    expect(await took(20 * 1024 * 1024)).toBeLessThan(Math.max(2000, 24 * eighth));
  });
});

describe('sender verdicts belong to one result and to the sender shown', () => {
  const trusted = 'mx.cloudflare.net';
  const verdicts = async (header: string, from = 'From: a@example.com') =>
    (
      await parseMail(text(`Authentication-Results: ${trusted}; ${header}\n${from}\n\nx\n`), {
        trustedAuthServId: trusted,
      })
    ).authResults;

  it('keeps an SPF verdict with its own domain, preferring the mail-from identity', async () => {
    for (const results of [
      'spf=pass smtp.helo=mx.evil.example; spf=fail smtp.mailfrom=bank.example',
      'spf=fail smtp.mailfrom=bank.example; spf=pass smtp.helo=mx.evil.example',
    ]) {
      expect(await verdicts(results)).toMatchObject({ spf: 'fail', spfDomain: 'bank.example' });
    }
    expect(
      await verdicts('spf=fail smtp.mailfrom=a.example; spf=pass smtp.mailfrom=b.example'),
    ).toMatchObject({
      spf: 'fail',
      spfDomain: 'a.example',
    });
    expect(await verdicts('spf=pass smtp.helo=mx.evil.example')).toEqual({
      spf: 'pass',
      dkim: 'unknown',
      dmarc: 'unknown',
    });
  });

  it('takes the first DMARC result, and none that is about another domain', async () => {
    expect(
      (await verdicts('dmarc=fail header.from=example.com; dmarc=pass header.from=example.com'))
        .dmarc,
    ).toBe('fail');
    expect((await verdicts('dmarc=pass header.from=evil.example')).dmarc).toBe('unknown');
    expect((await verdicts('dmarc=pass header.from=EXAMPLE.com')).dmarc).toBe('pass');
  });

  it.each([
    'spf=pass smtp.mailfrom=SRS0=HHH=TT=orig.example=user@fwd.example',
    'spf=pass smtp.mailfrom=prvs=0123456789=user@fwd.example',
    'spf=pass smtp.mailfrom=bounces+1234-ab=example.org@fwd.example',
    'dkim=pass header.b=ab/== header.d=fwd.example',
  ])('reads a value with = in it: %s', async (results) => {
    const found = await verdicts(results);
    expect(found.spfDomain ?? found.dkimDomains?.[0]).toBe('fwd.example');
  });

  it.each([
    'From: boss@bank.example\nFrom: a@evil.example',
    'From: a@evil.example, boss@bank.example',
    'From: team: a@evil.example, boss@bank.example;',
    'Subject: no sender',
  ])('gives no verdicts for %j', async (from) => {
    expect(
      await verdicts(
        'spf=pass smtp.mailfrom=evil.example; dkim=pass header.d=bank.example; dmarc=pass',
        from,
      ),
    ).toEqual(unknown);
  });
});

describe('messages beyond the limits', () => {
  it.each([
    ['nesting', deeplyNested(200)],
    ['the number of parts', manyParts(5000)],
    ['the size of the headers', hugeHeaders(3 * 1024 * 1024)],
  ])('are called too complex when it is %s', async (_what, raw) => {
    await expect(parseMail(raw)).rejects.toBeInstanceOf(MailTooComplex);
  });

  it('are still listed by what their headers say', async () => {
    const raw = text(
      'From: Ann <ann@example.com>\nSubject: Deep\nDate: 1 Dec 2026 09:00 +0000\n\n',
    );
    const mail = await parseHeaders(Buffer.concat([raw, manyParts(5000)]));
    expect(mail).toMatchObject({
      subject: 'Deep',
      from: { address: 'ann@example.com', name: 'Ann' },
    });
    expect(mail.text).toBe('');
    expect(mail.parts).toEqual([]);
    // Headers far past what is read are cut, not refused.
    expect((await parseHeaders(hugeHeaders(3 * 1024 * 1024))).from?.address).toBe(
      'big@example.com',
    );
    await expect(parseHeaders(new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(UnreadableMail);
  });
});

describe('forwarded messages', () => {
  it('keep a named text file inside them a file', async () => {
    const inner = [
      'Content-Type: multipart/mixed; boundary="i"',
      '',
      '--i',
      'Content-Type: text/plain',
      '',
      'forwarded words',
      '--i',
      'Content-Type: text/plain; name="notes.txt"',
      '',
      'notes',
      '--i--',
    ].join('\n');
    const mail = await parseMail(text(`Content-Type: message/rfc822\n\n${inner}\n`));
    expect(mail.text).toContain('forwarded words');
    // And the mail itself is a file, though its words are read in the body.
    expect(mail.parts.map((p) => p.filename)).toEqual(['notes.txt', 'message.eml']);
  });
});

describe('what the review found', () => {
  const word = (value: string, cut: number) => {
    const bytes = Buffer.from(value);
    return [bytes.subarray(0, cut), bytes.subarray(cut)]
      .map((piece) => `=?UTF-8?B?${piece.toString('base64')}?=`)
      .join('\n ');
  };
  const part = (headers: string[], body: string) => ['--m', ...headers, '', body].join('\n');
  const mixed = (...parts: string[]) =>
    parseMail(
      text(
        `From: a@example.com\nContent-Type: multipart/mixed; boundary="m"\n\n${parts.join('\n')}\n--m--\n`,
      ),
    );

  it('keeps every To and Cc header when one of them needs merging', async () => {
    const name = word('สมชาย', 4);
    const mail = await parseMail(
      text(
        `To: ${name} <a@example.com>\nTo: b@example.com\nCc: ${name} <c@example.com>\nCc: d@example.com\n\nx\n`,
      ),
    );
    expect(mail.to.map((a) => a.address)).toEqual(['a@example.com', 'b@example.com']);
    expect(mail.cc).toEqual([
      { address: 'c@example.com', name: 'สมชาย' },
      { address: 'd@example.com' },
    ]);
    const bcc = await parseMail(text(`Bcc: ${name} <e@example.com>\n\nx\n`));
    expect(bcc.bcc).toEqual([{ address: 'e@example.com', name: 'สมชาย' }]);
  });

  it('leaves single and already readable words as they are', async () => {
    const mail = await parseMail(
      text('Subject: =?utf-8?q?สวัสดี?= and =?utf-8?q?ดี?= =?utf-8?q?มาก?=\n\nx\n'),
    );
    expect(mail.subject).toBe('สวัสดี and ดีมาก');
  });

  it('reads a file name cut inside a character', async () => {
    const name = 'รายงานประจำเดือน.pdf';
    const mail = await mixed(
      part(['Content-Type: text/plain'], 'x'),
      part(
        [
          'Content-Type: application/pdf',
          `Content-Disposition: attachment; filename="${word(name, 25)}"`,
        ],
        'data',
      ),
    );
    expect(mail.parts.map((p) => p.filename)).toEqual([name]);
  });

  it('keeps named text and HTML attachments as files', async () => {
    const mail = await mixed(
      part(['Content-Type: text/plain'], 'the message'),
      part(
        ['Content-Type: text/plain', 'Content-Disposition: inline; filename="notes.txt"'],
        'notes',
      ),
      part(['Content-Type: text/plain; name="log.txt"'], 'log'),
      part(
        ['Content-Type: text/html', 'Content-Disposition: inline; filename="page.html"'],
        '<p>page</p>',
      ),
    );
    expect(mail.text.trim()).toBe('the message');
    expect(mail.html).toBeNull();
    expect(mail.parts.map((p) => p.filename)).toEqual(['notes.txt', 'log.txt', 'page.html']);
  });

  it('reads the HTML when the plain version is empty', async () => {
    const mail = await parseMail(
      text(
        'Content-Type: multipart/alternative; boundary="a"\n\n--a\nContent-Type: text/plain\n\n  \n--a\nContent-Type: text/html\n\n<p>Real words</p>\n--a--\n',
      ),
    );
    expect(mail.text).toBe('Real words');
  });

  it('cleans NUL out of bodies', async () => {
    const mail = await parseMail(text('Content-Type: text/plain\n\na\0b\n'));
    expect(mail.text).toBe('ab\n');
  });

  it('looks up inline images once, however many there are', async () => {
    const parts = Array.from({ length: 1900 }, (_, i) =>
      part(['Content-Type: image/png', `Content-ID: <p${i}@x.example>`], 'x'),
    ).join('\n');
    // Megabytes of markup, and still a body that would be shown.
    const html = `<img src="cid:p7%40x.example"><p title="${'filler '.repeat(270_000)}">x</p>`;
    const raw = text(
      `Content-Type: multipart/related; boundary="m"\n\n--m\nContent-Type: text/html\n\n${html}\n${parts}\n--m--\n`,
    );
    const started = performance.now();
    const mail = await parseMail(raw);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(mail.parts.filter((p) => p.placed).map((p) => p.contentId)).toEqual(['p7@x.example']);
  });

  it.each(['<b>', '<ul><li>', '<table><tr><td>', '<ol type="i" start="10000"><li>x</li></ol>'])(
    'reads 2 MB of %s in time',
    async (unit) => {
      const raw = text(
        `Content-Type: text/html\n\n${unit.repeat(Math.ceil(2_000_000 / unit.length))}\n`,
      );
      const started = performance.now();
      await parseMail(raw);
      expect(performance.now() - started).toBeLessThan(2000);
    },
  );

  it('reads a message after a byte order mark and blank lines', async () => {
    const raw = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('\r\n\r\nSubject: s\r\n\r\nx\r\n'),
    ]);
    expect((await parseMail(raw)).subject).toBe('s');
  });

  it('writes safe file names of bounded length', async () => {
    const names = [
      'a\u200bb\u2028c.txt',
      'what? <is> "this"|.txt',
      'dots... .',
      `${'ก'.repeat(300)}.pdf`,
      `${'😀'.repeat(150)}.pdf`,
    ];
    const mail = await mixed(
      ...names.map((name) =>
        part(
          [
            'Content-Type: application/octet-stream',
            `Content-Disposition: attachment; filename*=utf-8''${encodeURIComponent(name)}`,
          ],
          'x',
        ),
      ),
    );
    const found = mail.parts.map((p) => p.filename);
    expect(found.slice(0, 3)).toEqual(['abc.txt', 'what_ _is_ _this__.txt', 'dots']);
    for (const name of found.slice(3)) {
      expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
      expect(name.endsWith('.pdf')).toBe(true);
      expect(name.isWellFormed()).toBe(true);
    }
  });

  it('bounds what a list can hold', async () => {
    const many = Array.from({ length: 5000 }, (_, i) => `u${i}@example.com`).join(',\n ');
    const mail = await parseMail(text(`To: ${many}\n\n${'y'.repeat(2_000_000)}\n`));
    expect(mail.to).toHaveLength(1000);
    expect(mail.text.length).toBeLessThanOrEqual(1_000_000);
  });
});

describe('how a list is left', () => {
  const mail = (...headers: string[]) =>
    new TextEncoder().encode(
      ['Subject: s', ...headers, '', 'Body <https://not.example/x>'].join('\r\n'),
    );

  it('takes the first web and mail address of the header', async () => {
    const ways = await listLeaving(
      mail(
        'List-Unsubscribe: <mailto:leave@list.example?subject=off>,',
        ' <https://list.example/u/1>, <https://list.example/u/2>',
        'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
      ),
    );
    expect(ways).toEqual({
      https: 'https://list.example/u/1',
      mailto: 'mailto:leave@list.example?subject=off',
      oneClick: true,
    });
  });

  it('posts to nothing that does not ask for it, and takes no other scheme', async () => {
    const plain = await listLeaving(mail('List-Unsubscribe: <http://list.example/u>'));
    expect(plain).toEqual({ https: null, mailto: null, oneClick: false });
    const page = await listLeaving(mail('List-Unsubscribe: <https://list.example/u>'));
    expect(page.oneClick).toBe(false);
  });
});
