import { readFileSync } from 'node:fs';
import { parseMail } from '@jodmai/core/mime';
import { describe, expect, it } from 'vitest';
import { type Arrival, prepare } from '../../src/ingest/prepare.ts';

const now = new Date('2026-12-10T00:00:00Z');
const arrival: Arrival = {
  blob: 'a'.repeat(64),
  receivedAt: now,
  auth: { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' },
  imported: false,
  fromSent: false,
  unreadable: false,
};
const mine = (address: string) => address.toLowerCase() === 'me@example.org';
const of = async (source: string, more: Partial<Arrival> = {}) =>
  prepare(
    await parseMail(new TextEncoder().encode(source), { trustedAuthServId: 'mx.example' }),
    { ...arrival, ...more },
    mine,
  );
const corpus = (name: string) =>
  readFileSync(new URL(`../../../../test/corpus/${name}`, import.meta.url), 'utf8');

describe('prepare', () => {
  it('keeps the date of a message, and takes its arrival from the delivery alone', async () => {
    const source = (date: string) => `From: a@example.com\r\nDate: ${date}\r\n\r\nx\r\n`;
    for (const imported of [false, true]) {
      const { message } = await of(source('10 Dec 2026 11:00:00 +0000'), { imported });
      expect(message.sent_at?.toISOString()).toBe('2026-12-10T11:00:00.000Z');
      expect(message).toMatchObject({ date_text: null, received_at: now });
    }
  });

  it.each([
    '1 Jan 2035 00:00:00 +0000',
    '1 Jan 1900 00:00:00 +0000',
    'Sat, 01 Jan -100000 00:00:00 +0000',
    'sometime last week',
  ])('takes the time of receipt for the date “%s”, and keeps what it said', async (said) => {
    const { message } = await of(`From: a@example.com\r\nDate: ${said}\r\n\r\nx\r\n`);
    expect(message).toMatchObject({ sent_at: now, date_text: said });
  });

  it('notes the sender as addresses are compared, and whether it is the owner', async () => {
    const mine = await of('From: Me <ME@Example.org>\r\n\r\nx\r\n');
    expect(mine.message).toMatchObject({ from_key: 'me@example.org', mine: true });
    expect((await of('From: a@example.com\r\n\r\nx\r\n')).message.mine).toBe(false);
    expect((await of('Subject: no sender\r\n\r\nx\r\n')).message.from_key).toBeNull();
  });

  it('is sent by the owner only from a Sent folder of an import', async () => {
    const source = 'From: Me <me@example.org>\r\nTo: a@example.com\r\n\r\nx\r\n';
    expect((await of(source, { imported: true, fromSent: true })).message.direction).toBe('out');
    expect((await of(source, { imported: true })).message.direction).toBe('in');
    expect((await of(source)).message.direction).toBe('in');
    const other = source.replace('me@example.org', 'them@example.com');
    expect((await of(other, { imported: true, fromSent: true })).message.direction).toBe('in');
  });

  it('believes the receiver’s header, else the verdicts that came with the delivery', async () => {
    const plain = 'From: a@example.com\r\n\r\nx\r\n';
    const signed = `Authentication-Results: mx.example; dmarc=fail header.from=example.com\r\n${plain}`;
    const auth = { spf: 'pass', dkim: 'pass', dmarc: 'pass' } as const;
    expect((await of(signed, { auth })).message).toMatchObject({ dmarc: 'fail', verified: false });
    expect((await of(plain, { auth })).message).toMatchObject({ dmarc: 'pass', verified: true });
    expect((await of(plain)).message.verified).toBe(false);
    expect((await of(plain, { imported: true })).message.verified).toBe(true);
    // A receiver's header in an imported file is the sender's own word.
    const forged = await of(signed.replace('dmarc=fail', 'dmarc=pass'), {
      imported: true,
      junk: true,
    });
    expect(forged.message).toMatchObject({ dmarc: 'unknown', verified: false });
  });

  it('cuts what no database index could hold, and what is no address', async () => {
    const long = 'x'.repeat(10_000);
    const prepared = await of(
      `From: ${long}@example.com\r\nTo: a@example.com, ${long}@example.com\r\nSubject: Re: ${long}\r\n` +
        `Message-ID: <${long}@x>\r\nReferences: <ok@x> <${long}@y>\r\nList-Id: <${long}>\r\n\r\nbody\r\n`,
    );
    const { message, participants } = prepared;
    expect(message.from_addr).toBeNull();
    // An id too long to index is stored as its hash, so that who cites it is still found.
    expect(message.message_id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(message.refs).toEqual(['ok@x', expect.stringMatching(/^sha256:[0-9a-f]{64}$/)]);
    expect(message.subject.length).toBe(2000);
    expect(message.topic.length).toBe(500);
    expect(message.list_id?.length).toBe(500);
    expect(participants.map((p) => [p.role, p.position, p.address])).toEqual([
      ['to', 0, 'a@example.com'],
    ]);
  });

  it('never carries a NUL into the database', async () => {
    const prepared = await of(
      'From: a@example.com\r\nMessage-ID: <a\0b@x>\r\nSubject: s\0s\r\n\r\nb\0dy\r\n',
    );
    expect(JSON.stringify(prepared)).not.toContain('\\u0000');
  });

  it('shows the new words as the preview and lists the parts', async () => {
    const reply = await of(
      'From: a@example.com\r\nSubject: Re: Lunch\r\n\r\nYes,\r\n\r\nfriday.\r\n\r\nOn Tue, 1 Dec 2026, Bo <b@example.com> wrote:\r\n> Lunch?\r\n',
    );
    expect(reply.message.preview).toBe('Yes, friday.');
    expect(reply.message.quote_start).toBeGreaterThan(0);
    expect(reply.message.topic).toBe('Lunch');
    const { attachments, message } = await of(corpus('thai-filename.eml'));
    expect(attachments.map((a) => a.filename)).toContain('รูปถ่าย.jpg');
    expect(message.has_html).toBe(false);
  });

  it('names a message by its content, and an unreadable one by its bytes', async () => {
    const source = 'From: a@example.com\r\nSubject: s\r\n\r\nx\r\n';
    const copy = `Received: by b.example\r\n${source}`;
    expect((await of(copy)).message.fingerprint).toBe((await of(source)).message.fingerprint);
    const unreadable = await of(source, { unreadable: true });
    expect(unreadable.message).toMatchObject({
      fingerprint: `raw:${'a'.repeat(64)}`,
      unreadable: true,
    });
  });
});
