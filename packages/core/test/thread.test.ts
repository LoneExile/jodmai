import { fingerprint } from '@jodmai/core/fingerprint';
import { parseMail } from '@jodmai/core/mime';
import { normalizeSubject } from '@jodmai/core/subject';
import {
  addsMembers,
  adopts,
  answeredAmong,
  membersOf,
  newcomers,
  type ThreadMail,
} from '@jodmai/core/thread';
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

const [me, ann, bo, cy, dee] = ['me', 'ann', 'bo', 'cy', 'dee'].map(
  (name) => `${name}@example.com`,
) as [string, string, string, string, string];
const phisher = 'phisher@evil.test';

/** A mail, known by the id `<key>@id`. */
const mail = (
  key: string,
  from: string,
  recipients: string[],
  more: Partial<ThreadMail> = {},
): ThreadMail => ({
  key,
  receivedAt: new Date(0),
  ids: [`${key}@id`],
  cites: [],
  from,
  recipients,
  own: false,
  mine: from === me,
  failed: false,
  ...more,
});

describe('answeredAmong', () => {
  const real = mail('real', ann, [me]);
  const claim = mail('claim', phisher, [me], { ids: ['real@id'] });
  const answered = (
    citing: ThreadMail,
    claimants: ThreadMail[],
    known: string[] = [],
  ): ThreadMail | 'ambiguous' | null =>
    answeredAmong(citing, claimants, {
      isOwner: (address) => address === me,
      isKnown: (address) => known.includes(address),
    });

  it('takes the one sender of an id, whoever cites it', () => {
    expect(answered(mail('cy', cy, [me]), [real])).toBe(real);
  });

  it('takes the claimant written to, when several claim an id', () => {
    expect(answered(mail('m', me, [ann], { own: true }), [claim, real])).toBe(real);
    expect(answered(mail('b', bo, [ann, me]), [claim, real])).toBe(real);
  });

  it('takes the author’s own earlier mail over a stranger’s claim that names him', () => {
    const naming = mail('claim', phisher, [me, ann], { ids: ['real@id'] });
    expect(answered(mail('a2', ann, [me]), [naming, real])).toBe(real);
  });

  it('else takes the claimant that wrote to its author', () => {
    const toBo = mail('real', ann, [me, bo]);
    expect(answered(mail('b', bo, [me]), [claim, toBo])).toBe(toBo);
  });

  it('settles nothing between one who wrote to its author and one who wrote where it writes', () => {
    const list = 'list@lists.example';
    const onList = mail('real', ann, [list]);
    const naming = mail('claim', phisher, [me, bo], { ids: ['real@id'] });
    expect(answered(mail('b', bo, [list]), [naming, onList])).toBe('ambiguous');
    expect(answered(mail('b', bo, [list]), [naming, onList], [ann])).toBe(onList);
  });

  it('never lets a claim that failed the check win over one that passed', () => {
    const forged = mail('forged', ann, [me], { ids: ['real@id'], failed: true });
    expect(answered(mail('b', bo, [ann, me]), [forged, real])).toBe(real);
    // And the stranger's passed claim does not win either: nothing is joined.
    const unchecked = mail('real', ann, [me], { failed: true });
    const follow = mail('a2', ann, [me], { failed: true });
    expect(answered(follow, [claim, unchecked])).toBe('ambiguous');
  });

  it('settles nothing otherwise', () => {
    expect(answered(mail('c', cy, [me]), [claim, real])).toBe('ambiguous');
    expect(answered(mail('c', cy, [ann, phisher]), [claim, real])).toBe('ambiguous');
    expect(answered(mail('m', me, [dee], { own: true }), [claim, real])).toBe('ambiguous');
  });

  it('lets only the owner answer a forged mail of the owner’s', () => {
    const forged = mail('f', me, [me], { failed: true });
    expect(answered(mail('c', cy, [me]), [forged])).toBeNull();
    expect(answered(mail('m', me, [me], { own: true }), [forged])).toBe(forged);
  });
});

describe('adopts', () => {
  const reply = mail('r', bo, [ann, me], { cites: ['a@id'] });

  it('takes a reply under the mail it was written to', () => {
    expect(adopts(mail('a', ann, [me, bo]), reply)).toBe(true);
    // The owner's own reply under the owner's own original, to which it names nobody.
    const own = mail('m', me, [cy], { own: true, cites: ['o@id'] });
    expect(adopts(mail('o', me, [ann], { own: true }), own)).toBe(true);
  });

  it('takes its author’s own earlier mail, which the reply was not written to', () => {
    // A follow-up to one's own mail, received before the mail it follows up.
    const followUp = mail('f', ann, [me], { cites: ['a@id'] });
    expect(adopts(mail('a', ann, [me]), followUp)).toBe(true);
    // Not one that failed the check: it is not known to be from that author at all.
    const forged = mail('f', ann, [me], { cites: ['a@id'], failed: true });
    expect(adopts(mail('a', ann, [me]), forged)).toBe(false);
  });

  it.each([
    ['one the reply was not written to', mail('x', phisher, [bo, me])],
    ['one that failed the sender check', mail('a', ann, [me], { failed: true })],
    ['a claim of the owner’s address', mail('o', me, [me])],
    ['one that answers the reply', mail('a', ann, [me], { cites: ['r@id'] })],
  ])('leaves it to %s', (_what, claimant) => {
    expect(adopts(claimant, reply)).toBe(false);
  });
});

describe('who takes part', () => {
  const start = mail('ann', ann, [me, bo]);
  const members = (...more: ThreadMail[]) => [...membersOf([start, ...more], start)].sort();

  it('is the starter and everyone it was written to', () => {
    expect(members()).toEqual([ann, bo, me].sort());
  });

  it('grows by the owner and by members, not by anyone else', () => {
    expect(members(mail('b', bo, [cy]), mail('d', dee, [phisher]))).toContain(cy);
    expect(members(mail('b', bo, [cy]), mail('d', dee, [phisher]))).not.toContain(phisher);
    expect(members(mail('m', me, [dee], { own: true }))).toContain(dee);
    // Who brought someone in may have been brought in later in the list.
    expect(members(mail('c', cy, [dee]), mail('b', bo, [cy]))).toContain(dee);
  });

  it('does not grow by a mail that failed the check or only claims to be the owner’s', () => {
    expect(members(mail('b', bo, [cy], { failed: true }))).not.toContain(cy);
    expect(members(mail('o', me, [cy]))).not.toContain(cy);
  });

  it('knows when a mail would add to it', () => {
    const now = membersOf([start], start);
    expect(addsMembers(mail('b', bo, [cy]), now)).toBe(true);
    expect(addsMembers(mail('b', bo, [ann]), now)).toBe(false);
    expect(addsMembers(mail('d', dee, [cy]), now)).toBe(false);
    expect(addsMembers(mail('m', me, [cy], { own: true }), now)).toBe(true);
  });

  const marked = (more: ThreadMail[], known: string[] = [], sides: ThreadMail[][] = []) => [
    ...newcomers([start, ...more], start, sides, (address) => known.includes(address)),
  ];

  it('marks as new whoever takes no part or failed the check', () => {
    expect(marked([])).toEqual([]);
    expect(marked([mail('b', bo, [ann])])).toEqual([]);
    expect(marked([mail('d', dee, [ann])])).toEqual(['d']);
    expect(marked([mail('b', bo, [ann], { failed: true })])).toEqual(['b']);
    expect(marked([mail('m', me, [dee], { own: true })])).toEqual([]);
    expect(marked([mail('s', me, [dee])])).toEqual([]);
  });

  describe('a stranger who began what somebody known is heard in', () => {
    const begun = mail('x', phisher, [me, ann, dee]);
    const marks = (...more: ThreadMail[]) => [
      ...newcomers([begun, ...more], begun, [], (address) => address === ann),
    ];

    it('is new, unless a word of it was for him', () => {
      expect(marks()).toEqual([]);
      // Ann answers the owner alone: nothing she wrote was for the stranger.
      expect(marks(mail('a', ann, [me]))).toEqual(['x']);
      expect(marks(mail('a', ann, [me, phisher]))).toEqual([]);
      expect(marks(mail('a', ann, [me]), mail('m', me, [phisher], { own: true }))).toEqual([]);
    });

    it('brings in by his word only those the owner knows', () => {
      expect(marks(mail('a', ann, [me]), mail('d', dee, [me]))).toEqual(['x', 'd']);
    });
  });

  it('keeps new whoever was new on either side of a late join, until the owner writes', () => {
    // Bo answered Ann's follow-up, which did not name him, before the mail that did came.
    const top = mail('a', ann, [me]);
    const late = mail('b', bo, [me]);
    const all = [start, top, late];
    const sides = [[start], [top, late]];
    const of = (more: ThreadMail[]) => [...newcomers([...all, ...more], start, sides, () => false)];
    expect(of([])).toEqual(['b']);
    expect(of([mail('m', me, [bo], { own: true })])).toEqual([]);
  });
});
