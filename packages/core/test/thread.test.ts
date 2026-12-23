import { fingerprint } from '@jodmai/core/fingerprint';
import { parseMail } from '@jodmai/core/mime';
import { normalizeSubject } from '@jodmai/core/subject';
import { type ThreadMail, threadMail } from '@jodmai/core/thread';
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

const [me, ann, bo, cy, dee, eve] = ['me', 'ann', 'bo', 'cy', 'dee', 'eve'].map(
  (name) => `${name}@example.com`,
) as [string, string, string, string, string, string];
const bank = 'bank@bank.example';
const phisher = 'phisher@evil.test';

/** A mail written on `day`, known by the id `<key>@id`. */
const mail = (
  key: string,
  day: number,
  from: string,
  recipients: string[],
  more: Partial<ThreadMail> = {},
): ThreadMail => ({
  key,
  ids: [`${key}@id`],
  cites: [],
  from,
  recipients,
  own: false,
  mine: from === me,
  failed: false,
  subject: 'Lunch',
  at: new Date(Date.UTC(2026, 11, 1) + day * 86_400_000),
  ...more,
});
const re = (...keys: string[]) => ({ cites: keys.map((k) => `${k}@id`), subject: 'Re: Lunch' });

/** The conversations as sorted keys, and who is marked new. */
const view = (mails: ThreadMail[]) => {
  const threads = new Map<string, string[]>();
  const marked: string[] = [];
  for (const [key, { thread, newcomer }] of [...threadMail(mails)].sort()) {
    threads.set(thread, [...(threads.get(thread) ?? []), key]);
    if (newcomer) marked.push(key);
  }
  return { threads: [...threads.values()].map((keys) => keys.join(' ')).sort(), new: marked };
};
const threads = (mails: ThreadMail[]) => view(mails).threads;

describe('who takes part', () => {
  it('is everyone a friend addressed when starting a group, and no one a stranger names', () => {
    const group = [
      mail('ann', 0, ann, [me, bo]),
      mail('bo', 1, bo, [ann, me], re('ann')),
      mail('cy', 2, cy, [me, ann, dee], re('ann')),
      mail('dee', 3, dee, [me, cy], re('cy')),
    ];
    expect(view(group)).toEqual({ threads: ['ann bo cy dee'], new: ['cy', 'dee'] });
  });

  it('keeps a member’s forward in the conversation, and marks the one forwarded to', () => {
    const forwarded = [
      mail('ann', 0, ann, [me, bo]),
      mail('fwd', 1, bo, [eve], { ...re('ann'), subject: 'Fwd: Lunch' }),
      mail('eve', 2, eve, [bo, me], re('fwd')),
    ];
    // Bo's mail brought Eve in, having passed the check.
    expect(view(forwarded)).toEqual({ threads: ['ann eve fwd'], new: [] });
    const stranger = mail('cy', 3, cy, [dee], re('ann'));
    expect(threads([...forwarded, stranger])).toEqual(['ann eve fwd', 'cy']);
  });

  it('grows by a member’s mail, unless that mail failed the sender check', () => {
    const brought = (failed: boolean) => [
      mail('ann', 0, ann, [me]),
      mail('ann2', 1, ann, [me, dee], { ...re('ann'), failed }),
      mail('dee', 2, dee, [me, ann], re('ann2')),
    ];
    expect(view(brought(false)).new).toEqual([]);
    expect(view(brought(true)).new).toEqual(['ann2', 'dee']);
  });

  it('includes whom the owner writes to', () => {
    const answered = [
      mail('ann', 0, ann, [me]),
      mail('cy', 1, cy, [me], re('ann')),
      mail('mine', 2, me, [cy], { ...re('cy'), own: true }),
    ];
    expect(view(answered)).toEqual({ threads: ['ann cy mine'], new: [] });
  });

  it('does not call a mail new because its reply came first', () => {
    const late = [mail('bo', 1, bo, [ann, me], re('ann')), mail('ann', 0, ann, [me, bo])];
    expect(view(late)).toEqual({ threads: ['ann bo'], new: [] });
  });

  it('never marks a genuine mail from the owner’s address, nor lets it bring anyone in', () => {
    const note = [
      mail('ann', 0, ann, [bo]),
      mail('self', 1, me, [ann, dee], re('ann')),
      mail('dee', 2, dee, [ann, me], re('self')),
    ];
    expect(view(note)).toEqual({ threads: ['ann dee self'], new: ['dee'] });
  });
});

describe('what cannot be done to a conversation', () => {
  const two = [
    mail('friend', 0, ann, [me], { subject: 'Trip' }),
    mail('bank', 1, bank, [me], { subject: 'Statement' }),
  ];

  it('is drawn into one with another by citing both', () => {
    const who = mail('who', 2, phisher, [me], re('friend', 'bank'));
    expect(view([...two, who])).toEqual({ threads: ['bank', 'friend who'], new: ['who'] });
    // The owner's answer copies the stranger's references: still nothing is merged.
    const reply = mail('mine', 3, me, [phisher], { ...re('who', 'bank', 'friend'), own: true });
    expect(threads([...two, who, reply])).toEqual(['bank', 'friend mine who']);
  });

  it('is not merged or left unmarked by a forged own address', () => {
    const forged = mail('forged', 2, me, [me], { ...re('friend', 'bank'), failed: true });
    expect(view([...two, forged])).toEqual({ threads: ['bank', 'forged friend'], new: ['forged'] });
  });

  // Every reply is written to the owner, so the owner's address is no proof of an answer.
  it('is not gathered by a forged own mail that claims an id others cite', () => {
    const replies = [
      mail('r1', 1, ann, [me], { ...re('gone'), subject: 'Re: A' }),
      mail('r2', 2, cy, [me], { ...re('gone'), subject: 'Re: B' }),
    ];
    const claim = mail('claim', 0, me, [me], { ids: ['gone@id'], failed: true });
    expect(threads([...replies, claim])).toEqual(['claim', 'r1', 'r2']);
  });

  it('is not gathered by a mail that only claims an id others cite', () => {
    const replies = [
      mail('r1', 1, ann, [bo, me], re('gone')),
      mail('r2', 2, cy, [bo, me], re('gone')),
    ];
    const claim = mail('claim', 0, phisher, [me], { ids: ['gone@id'] });
    expect(threads([...replies, claim])).toEqual(['claim', 'r1', 'r2']);
  });

  it('keeps a reply with the owner’s mail when a stranger reuses its id', () => {
    const reused = [
      mail('mine', 0, me, [ann], { own: true }),
      mail('copy', 1, phisher, [me], { ids: ['mine@id'] }),
      mail('ann', 2, ann, [me], re('mine')),
    ];
    expect(threads(reused)).toEqual(['ann mine', 'copy']);
  });
});

describe('a mail that arrives after its replies', () => {
  const replies = [
    mail('r1', 1, ann, [me, bo], re('root')),
    mail('r2', 2, me, [cy], { ...re('root'), own: true }),
  ];

  it('joins them, when it is what they answered', () => {
    expect(threads(replies)).toEqual(['r1', 'r2']);
    expect(view([...replies, mail('root', 0, bo, [ann, me])])).toEqual({
      threads: ['r1 r2 root'],
      new: [],
    });
  });

  it('survives mails that cite each other', () => {
    const loop = [mail('a', 0, ann, [me], re('b')), mail('b', 1, bo, [me, ann], re('a'))];
    expect(view(loop)).toEqual({ threads: ['a b'], new: ['b'] });
  });
});

describe('a reply without headers', () => {
  const root = mail('root', 0, ann, [me, bo]);
  const later = (from: string, more: Partial<ThreadMail> = {}, day = 5) =>
    threads([root, mail('s', day, from, [me], { subject: 'Re: Lunch', ...more })]);

  it('joins by subject for someone who takes part, within 30 days', () => {
    expect(later(ann)).toEqual(['root s']);
    expect(later(bo, { subject: 'ส่งต่อ: Lunch' })).toEqual(['root s']);
    expect(later(me, { own: true, recipients: [ann] })).toEqual(['root s']);
  });

  it.each([
    ['from someone outside', cy, {}],
    ['that names a participant in To or Cc', cy, { recipients: [me, ann] }],
    ['that failed the sender check', ann, { failed: true }],
    ['with no reply mark', ann, { subject: 'Lunch' }],
    ['with no subject', ann, { subject: 'Re:' }],
    ['of the owner to someone outside', me, { own: true, recipients: [cy] }],
  ])('stays apart: one %s', (_what, from, more) => {
    expect(later(from, more)).toEqual(['root', 's']);
  });

  it('stays apart after 30 days, and picks the latest otherwise', () => {
    expect(later(ann, {}, 31)).toEqual(['root', 's']);
    const both = [root, mail('new', 18, ann, [me]), mail('s', 20, ann, [me], re())];
    expect(threads(both)).toEqual(['new s', 'root']);
  });
});

describe('any order of arrival', () => {
  let seed = 1;
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const pick = <T>(list: T[]) => list[random(list.length)] as T;
  const shuffled = <T>(list: T[]) => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
    }
    return copy;
  };
  const people = [me, ann, bo, cy, dee, eve];
  const some = () => people.filter(() => random(3) === 0);
  /** Small sets, dense in shared ids, subjects and people. */
  const set = () =>
    Array.from({ length: 2 + random(14) }, (_, i) => {
      const from = pick(people);
      const own = from === me && random(2) === 0;
      return mail(`m${i}`, random(40), from, own ? some().filter((p) => p !== me) : some(), {
        mine: from === me,
        ids: [random(8) === 0 ? 'shared@id' : `m${i}@id`],
        cites: random(3) === 0 ? [] : [pick(['shared@id', `m${random(16)}@id`, 'gone@id'])],
        subject: pick(['Lunch', 'Re: Lunch', 'Re: Trip', '']),
        failed: !own && random(5) === 0,
        own,
      });
    });

  it('gives the same conversations and marks', () => {
    for (let round = 0; round < 500; round++) {
      const mails = set();
      const want = [...threadMail(mails)].sort();
      for (let order = 0; order < 6; order++) {
        expect([...threadMail(shuffled(mails))].sort()).toEqual(want);
      }
    }
  });
});
