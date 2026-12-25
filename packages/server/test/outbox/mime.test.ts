import { parseMail } from '@jodmai/core/mime';
import { describe, expect, it } from 'vitest';
import {
  buildMime,
  type OutgoingMail,
  stripBcc,
  UnsendableAddress,
} from '../../src/outbox/mime.ts';

const mail = (over: Partial<OutgoingMail> = {}): OutgoingMail => ({
  messageId: 'b1f0@example.com',
  date: new Date('2026-12-22T02:05:00Z'),
  from: { address: 'arin@example.com', name: 'อาริน เทพวงศ์' },
  to: [{ address: 'Ann@Example.NET', name: 'สมชาย ใจดี' }],
  cc: [{ address: 'bo@example.net', name: 'Bo, "the" <gardener>' }],
  bcc: [{ address: 'secret.friend@example.org', name: 'ลับ สุดยอด' }],
  subject: 'นัดพรุ่งนี้: เจอกันที่ท่าเรือตอนเจ็ดโมงเช้านะ อย่าลืมเอาร่มมาด้วย',
  text: 'สวัสดี\nพรุ่งนี้เจอกัน\n',
  html: '<p>สวัสดี</p>',
  inReplyTo: 'two@example.net',
  references: ['one@example.net', 'two@example.net'],
  files: [],
  ...over,
});

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const head = (bytes: Uint8Array) => text(bytes).split('\r\n\r\n')[0] as string;

describe('buildMime', () => {
  it('reads back with the same names, subject, ids and words', async () => {
    const { wire } = await buildMime(mail());
    const read = await parseMail(wire);
    expect(read.from).toEqual({ address: 'arin@example.com', name: 'อาริน เทพวงศ์' });
    // The mailbox keeps its case; a domain has none.
    expect(read.to).toEqual([{ address: 'Ann@example.net', name: 'สมชาย ใจดี' }]);
    expect(read.cc).toEqual([{ address: 'bo@example.net', name: 'Bo, "the" <gardener>' }]);
    expect(read.subject).toBe(mail().subject);
    expect(read.messageId).toBe('b1f0@example.com');
    expect(read.inReplyTo).toEqual(['two@example.net']);
    expect(read.references).toEqual(['one@example.net', 'two@example.net']);
    expect(read.date).toEqual(mail().date);
    expect(read.text.trim()).toBe('สวัสดี\nพรุ่งนี้เจอกัน');
    expect(read.html).toContain('<p>สวัสดี</p>');
    // Sending takes printable ASCII in addresses; what else a header holds is encoded.
    expect(/^[\x20-\x7e\r\n\t]*$/.test(head(wire))).toBe(true);
  });

  it('keeps Bcc in what is stored and the recipients, and nowhere on the wire', async () => {
    const { stored, wire, recipients, from } = await buildMime(mail());
    expect(from).toBe('arin@example.com');
    expect(recipients).toEqual(['Ann@Example.NET', 'bo@example.net', 'secret.friend@example.org']);
    expect((await parseMail(stored)).bcc).toEqual([
      { address: 'secret.friend@example.org', name: 'ลับ สุดยอด' },
    ]);
    expect((await parseMail(wire)).bcc).toEqual([]);
    expect(text(wire)).not.toContain('secret.friend');
    expect(head(wire)).not.toMatch(/^bcc/im);
    // Nothing else differs.
    expect(text(stripBcc(stored))).toBe(text(wire));
    expect(stored.length).toBeGreaterThan(wire.length);
  });

  it('takes them out of mail kept with bare line ends, as imported mail can be', () => {
    const kept =
      'From: a@example.com\nBcc: one@example.net,\n two@example.net\nResent-Bcc: three@example.net\nSubject: s\n\nBcc: stays, it is his words\n';
    const out = new TextDecoder().decode(stripBcc(new TextEncoder().encode(kept)));
    expect(out).toBe('From: a@example.com\nSubject: s\n\nBcc: stays, it is his words\n');
  });

  it('takes out a Bcc that runs over many lines', async () => {
    const bcc = Array.from({ length: 30 }, (_, i) => ({
      address: `hidden-person-number-${i}@example.org`,
      name: `คนที่ ${i}`,
    }));
    const { wire, recipients } = await buildMime(mail({ bcc }));
    expect(recipients).toHaveLength(32);
    expect(text(wire)).not.toContain('hidden-person');
    expect((await parseMail(wire)).to).toHaveLength(1);
  });

  it('sends to each mailbox once', async () => {
    const { recipients } = await buildMime(
      mail({ bcc: [{ address: 'ann@example.net' }, { address: 'BO@example.net' }] }),
    );
    expect(recipients).toEqual(['Ann@Example.NET', 'bo@example.net']);
  });

  it('writes a domain in other letters as it is looked up', async () => {
    const { recipients, wire } = await buildMime(
      mail({ to: [{ address: 'ann@บริษัท.example' }], cc: [], bcc: [] }),
    );
    expect(recipients[0]).toMatch(/^ann@xn--[a-z0-9-]+\.example$/);
    expect(head(wire)).toContain(`To: ${recipients[0]}`);
  });

  it.each([
    'สมชาย@example.com',
    'a b@example.com',
    'ann@exa mple.com',
    '"quoted"@example.com',
    'ann@example.com\r\nBcc: x@example.net',
    'ann@example.com,bo@example.net',
    '<ann@example.com>',
    'ann',
    '@example.com',
  ])('refuses the address %j', async (address) => {
    await expect(buildMime(mail({ to: [{ address }] }))).rejects.toThrow(UnsendableAddress);
  });

  it('lets no name, subject, id or file name start a header of its own', async () => {
    const sly = 'x\r\nBcc: taken@example.net\r\n';
    const { wire, recipients } = await buildMime(
      mail({
        subject: sly,
        from: { address: 'arin@example.com', name: sly },
        to: [{ address: 'ann@example.net', name: sly }],
        cc: [],
        bcc: [],
        inReplyTo: sly,
        references: [sly],
        files: [{ filename: sly, contentType: sly, content: new Uint8Array([1]) }],
      }),
    );
    expect(recipients).toEqual(['ann@example.net']);
    expect(text(wire)).not.toMatch(/^bcc:/im);
    const read = await parseMail(wire);
    expect(read.bcc).toEqual([]);
    expect(read.inReplyTo).toEqual([]);
  });

  it('carries files byte for byte, under their Thai names', async () => {
    const files = [
      { filename: 'ตารางเรือ.txt', contentType: 'text/plain', content: Buffer.from('a\nb\r\nc\r') },
      {
        filename: 'letter.eml',
        contentType: 'message/rfc822',
        content: Buffer.from('A: b\n\nc\n'),
      },
      { filename: '../up', contentType: 'nonsense', content: new Uint8Array([0, 255, 13, 10]) },
    ];
    const { wire } = await buildMime(mail({ files }));
    const read = await parseMail(wire);
    expect(read.parts.map((part) => [part.filename, part.contentType, part.size])).toEqual([
      ['ตารางเรือ.txt', 'text/plain', 7],
      ['letter.eml', 'application/octet-stream', 8],
      ['_up', 'application/octet-stream', 4],
    ]);
    expect(read.text.trim()).toBe('สวัสดี\nพรุ่งนี้เจอกัน');
  });

  it('reads no file and fetches no page, whatever a body says', async () => {
    const html = '<img src="file:///etc/passwd"><img src="http://127.0.0.1:1/x">';
    const { wire } = await buildMime(mail({ html }));
    expect((await parseMail(wire)).html).toContain(html);
    expect((await parseMail(wire)).parts).toEqual([]);
  });

  it('writes a plain mail with no answer and no HTML', async () => {
    const { wire } = await buildMime(mail({ html: null, inReplyTo: null, references: [] }));
    const read = await parseMail(wire);
    expect(read.html).toBeNull();
    expect(head(wire)).not.toMatch(/^(in-reply-to|references):/im);
  });
});
