import { describe, expect, it } from 'vitest';
import {
  headerFields,
  linkDomains,
  markedByItsServer,
  type Signs,
  SPAM_AT,
  spamPoints,
  spamWords,
  wordVerdict,
} from '../src/spam.ts';
import type { AuthVerdicts } from '../src/types.ts';

const mail = (text: string, subject = '') => ({ subject, text, sender: null });

describe('words', () => {
  it('splits Thai between its words', () => {
    const words = spamWords(mail('ยินดีด้วยคุณได้รับรางวัลใหญ่', 'โอนเงินด่วน'));
    expect(words).toEqual(expect.arrayContaining(['รางวัล', 'เงิน', 'ยินดี']));
  });

  it('keeps whole the Thai words that are written with sara am', () => {
    expect(spamWords(mail('สำหรับสมาชิกจำนวนจำกัด'))).toEqual(['สำหรับ', 'สมาชิก', 'จำนวน', 'จำกัด']);
  });

  it('takes each once, leaves numbers out, and adds where it is from', () => {
    const words = spamWords({
      subject: 'Win WIN',
      text: 'win 1,000,000 now a',
      sender: 'prize.example',
      links: ['claim.example'],
      files: ['application/zip'],
    });
    expect(words).toEqual([
      'win',
      'now',
      'from:prize.example',
      'link:claim.example',
      'file:application/zip',
    ]);
  });

  it('takes no word of the body for its own signs of where a mail is from', () => {
    const words = spamWords(mail('from:bank.example link:bank.example file:application/pdf'));
    expect(words.filter((word) => /^(from|link|file):/.test(word))).toEqual([]);
  });

  it('weighs a bounded part of a mail however large', () => {
    const many = Array.from({ length: 300_000 }, (_, i) => `w${i.toString(36)}`).join(' ');
    const started = Date.now();
    expect(spamWords(mail(many)).length).toBeLessThanOrEqual(400);
    // One long run with no space between, as Thai is written.
    expect(spamWords(mail('รางวัล'.repeat(200_000))).length).toBeLessThanOrEqual(400);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('gives up once its time is past', () => {
    expect(() => spamWords(mail('hello there'), Date.now() - 1)).toThrow('time');
  });
});

describe('what the words say', () => {
  const taught = { spam: 40, good: 40 };
  const counts: Record<string, { spam: number; good: number }> = {
    prize: { spam: 30, good: 0 },
    claim: { spam: 25, good: 0 },
    winner: { spam: 20, good: 0 },
    meeting: { spam: 0, good: 30 },
    lunch: { spam: 1, good: 20 },
  };
  const of = (word: string) => counts[word];

  it('says nothing until enough of both was taught', () => {
    expect(wordVerdict(['prize'], of, { spam: 29, good: 500 })).toBeNull();
    expect(wordVerdict(['prize'], of, { spam: 500, good: 29 })).toBeNull();
  });

  it('is near certain of words only spam had, and of the opposite', () => {
    const spam = wordVerdict(['prize', 'claim', 'winner', 'the'], of, taught);
    expect(spam?.probability).toBeGreaterThanOrEqual(0.99);
    expect(spam?.telling).toEqual(['prize', 'claim', 'winner']);
    expect(wordVerdict(['meeting', 'lunch'], of, taught)?.probability).toBeLessThan(0.1);
    expect(wordVerdict(['unheard'], of, taught)?.probability).toBe(0.5);
  });
});

describe('points', () => {
  const auth: AuthVerdicts = {
    spf: 'pass',
    dkim: 'pass',
    dmarc: 'pass',
    spfDomain: 'a.example',
    dkimDomains: ['a.example'],
  };
  const clean: Signs = {
    words: null,
    checks: { auth: { ...auth }, address: 'x@a.example', score: 0 },
    poses: false,
    markedByItsServer: false,
  };
  const failed: AuthVerdicts = { spf: 'fail', dkim: 'fail', dmarc: 'fail' };

  it('gives none to a mail with nothing against it', () => {
    expect(spamPoints(clean)).toEqual({ points: 0, reasons: [] });
  });

  it('never files a mail for one technical fault', () => {
    const faults: Signs[] = [
      { ...clean, checks: { auth: failed, address: 'x@a.example', score: 0 } },
      {
        ...clean,
        checks: {
          auth: { spf: 'pass', dkim: 'none', dmarc: 'none', spfDomain: 'other.example' },
          address: 'x@a.example',
          score: 0,
        },
      },
      { ...clean, checks: { auth: { ...auth }, address: 'x@a.example', score: 5 } },
      { ...clean, markedByItsServer: true },
    ];
    for (const signs of faults) {
      const { points, reasons } = spamPoints(signs);
      expect(points).toBeGreaterThan(0);
      expect(points).toBeLessThan(SPAM_AT);
      expect(reasons).toHaveLength(1);
    }
  });

  it('counts a failed DMARC check once, and says why in words', () => {
    const scored = spamPoints({
      ...clean,
      checks: { auth: failed, address: 'x@a.example', score: 4 },
    });
    expect(scored.points).toBe(4);
    expect(scored.reasons).toEqual([
      'The sender could not be verified.',
      'Cloudflare scored it 4 of 5.',
    ]);
  });

  it('counts no header against a mail when our side cannot be told apart', () => {
    expect(spamPoints({ ...clean, checks: null }).points).toBe(0);
  });

  it('lets strong words file on their own, weaker ones only with another sign', () => {
    const words = (probability: number) => ({ probability, telling: ['prize', 'click'] });
    expect(spamPoints({ ...clean, words: words(0.995) }).points).toBe(SPAM_AT);
    expect(spamPoints({ ...clean, words: words(0.95) }).points).toBe(2);
    const posing = spamPoints({ ...clean, words: words(0.95), poses: 'bank.example' });
    expect(posing.reasons).toEqual([
      'Reads like mail you marked as spam: prize, click.',
      'Pretends to be bank.example.',
    ]);
  });
});

describe('what the sender writes', () => {
  it('reads header fields, folded ones whole, and nothing of the body', () => {
    const raw = 'Subject: a\r\n b\r\nX-Spam-Flag: YES\r\n\r\nX-CF-SpamH-Score: 5\r\n';
    const fields = headerFields(new TextEncoder().encode(raw));
    expect(fields).toEqual([
      { name: 'subject', value: 'a\r\n b' },
      { name: 'x-spam-flag', value: 'YES' },
    ]);
    expect(markedByItsServer(fields)).toBe(true);
    expect(markedByItsServer([{ name: 'x-spam-status', value: 'No, score=0' }])).toBe(false);
  });

  it('takes the host a link really goes to', () => {
    const html =
      '<a href="https://bank.example@evil.example/x">bank.example</a> <a href=http://A.Example:8080>a</a>';
    expect(linkDomains(html)).toEqual(['evil.example', 'a.example']);
  });

  it('cannot be held up by the links it is given', () => {
    const started = Date.now();
    linkDomains(`${'href='.repeat(20_000)}${' '.repeat(100_000)}`);
    linkDomains(`href=${' '.repeat(190_000)}x`);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
