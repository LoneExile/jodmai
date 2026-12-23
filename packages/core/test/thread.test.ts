import { fingerprint } from '@jodmai/core/fingerprint';
import { parseMail } from '@jodmai/core/mime';
import { normalizeSubject } from '@jodmai/core/subject';
import { type ThreadRef, threadDecision } from '@jodmai/core/thread';
import { describe, expect, it } from 'vitest';

describe('normalizeSubject', () => {
  it.each([
    ['Re: RE[2]: Fwd: Lunch ', 'Lunch'],
    ['FW: fw(3): Trip', 'Trip'],
    ['ตอบกลับ: ส่งต่อ: นัดวันเสาร์', 'นัดวันเสาร์'],
    ['AW: SV : Plan', 'Plan'],
    ['Regarding: the roof', 'Regarding: the roof'],
    ['Re:', ''],
    ['  Two   spaces\tand a tab ', 'Two spaces and a tab'],
  ])('%j -> %j', (given, want) => {
    expect(normalizeSubject(given)).toBe(want);
  });
});

const raw = (headers: string[], body: string) =>
  new TextEncoder().encode([...headers, '', body].join('\r\n'));
const headers = [
  'From: Ann <ann@example.com>',
  'To: me@example.org',
  'Subject: Lunch',
  'Date: Tue, 01 Dec 2026 09:00:00 +0700',
  'Message-ID: <a@mail.example>',
];

describe('fingerprint', () => {
  const print = async (extra: string[], body = 'See you.') =>
    fingerprint(await parseMail(raw([...extra, ...headers], body)));

  it('ignores what the path adds and notices what the sender wrote', async () => {
    const first = await print([
      'Received: from a.example by b.example',
      'Authentication-Results: x; spf=pass',
    ]);
    const second = await print([
      'Received: from c.example by d.example',
      'Authentication-Results: y; spf=fail',
    ]);
    expect(second).toBe(first);
    expect(first).toMatch(/^[\da-f]{64}$/);
    expect(await print([], 'See you!')).not.toBe(first);
  });

  it('notices a changed attachment and a changed id', async () => {
    const attached = (content: string) =>
      fingerprint_(
        `Content-Type: multipart/mixed; boundary="m"\r\n\r\n--m\r\nContent-Type: text/plain\r\n\r\nx\r\n--m\r\nContent-Disposition: attachment; filename="a"\r\n\r\n${content}\r\n--m--\r\n`,
      );
    const fingerprint_ = async (rest: string) =>
      fingerprint(await parseMail(new TextEncoder().encode(`${headers.join('\r\n')}\r\n${rest}`)));
    expect(await attached('one')).not.toBe(await attached('two'));
    const other = headers.map((h) => h.replace('<a@', '<b@'));
    expect(await fingerprint(await parseMail(raw(other, 'See you.')))).not.toBe(await print([]));
  });
});

const day = 86_400_000;
const at = new Date('2026-12-10T00:00:00Z');
const ref = (threadId: string, ageDays = 1, participants = ['ann@example.com']): ThreadRef => ({
  threadId,
  lastAt: new Date(at.getTime() - ageDays * day),
  participants,
});
const decide = (
  subject: string,
  found: { byRef?: ThreadRef[]; bySubject?: ThreadRef[] },
  message: Partial<Parameters<typeof threadDecision>[0]> = {},
) =>
  threadDecision(
    {
      from: 'Ann@Example.com',
      recipients: ['me@example.org'],
      own: false,
      unverified: false,
      subject,
      at,
      ...message,
    },
    { byRef: [], bySubject: [], ...found },
  );
const into = (threadId: string | null, merge: string[] = [], newcomer = false) => ({
  threadId,
  merge,
  newcomer,
});
const friend = ref('friend', 5, ['friend@example.com']);
const bank = ref('bank', 1, ['bank@bank.example']);
const stranger = { from: 'phisher@evil.test' };

describe('threadDecision', () => {
  it('follows references before subjects, and merges threads that one mail connects', () => {
    expect(decide('Re: x', { byRef: [ref('r')], bySubject: [ref('s')] })).toEqual(into('r'));
    expect(decide('x', { byRef: [ref('a'), ref('b'), ref('a'), ref('c')] })).toEqual(
      into('a', ['b', 'c']),
    );
  });

  it('keeps a newcomer who answers with the thread, marked as new there', () => {
    expect(decide('Re: x', { byRef: [friend] }, stranger)).toEqual(into('friend', [], true));
  });

  it('lets nobody merge two threads who does not take part in both', () => {
    expect(decide('x', { byRef: [friend, bank] }, stranger)).toEqual(into('friend', [], true));
    expect(decide('x', { byRef: [bank, ref('a'), ref('b')] })).toEqual(into('a', ['b']));
  });

  it('lets a sender who failed the check merge nothing', () => {
    expect(decide('x', { byRef: [ref('a'), ref('b')] }, { unverified: true })).toEqual(into('a'));
  });

  it('counts the owner’s own mail as part of every thread it cites', () => {
    const own = { from: 'me@example.org', own: true, recipients: ['colleague@example.com'] };
    expect(decide('Fwd: x', { byRef: [friend, bank] }, own)).toEqual(into('friend', ['bank']));
  });

  it('joins by subject only a reply or forward from someone taking part, within 30 days', () => {
    expect(decide('Lunch', { bySubject: [ref('s')] })).toEqual(into(null));
    expect(decide('Re: Lunch', { bySubject: [ref('s')] })).toEqual(into('s'));
    expect(decide('ส่งต่อ: Lunch', { bySubject: [ref('s')] })).toEqual(into('s'));
    expect(decide('Re: Lunch', { bySubject: [ref('s', 31)] })).toEqual(into(null));
    expect(decide('Re: Lunch', { bySubject: [ref('s', 1, ['bo@example.com'])] })).toEqual(
      into(null),
    );
    expect(decide('Re: Lunch', { bySubject: [ref('old', 20), ref('new', 2)] }).threadId).toBe(
      'new',
    );
  });

  it('is not joined by naming a participant in To or Cc', () => {
    const named = { ...stranger, recipients: ['me@example.org', 'friend@example.com'] };
    expect(decide('Re: Lunch', { bySubject: [friend] }, named)).toEqual(into(null));
  });

  it('is not joined by subject by a sender who failed the check', () => {
    expect(decide('Re: Lunch', { bySubject: [ref('s')] }, { unverified: true })).toEqual(
      into(null),
    );
  });

  it('joins the owner’s reply to whom they write', () => {
    const own = { from: 'me@example.org', own: true, recipients: ['friend@example.com'] };
    expect(decide('Re: Lunch', { bySubject: [friend] }, own)).toEqual(into('friend'));
  });

  it('never joins on an empty subject', () => {
    expect(decide('Re:', { bySubject: [ref('s')] }).threadId).toBeNull();
  });
});
