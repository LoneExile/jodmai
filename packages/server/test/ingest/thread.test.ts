import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Fixture, threadStore } from './thread-store.ts';

const [me, ann, bo, cy, dee, eve] = ['me', 'ann', 'bo', 'cy', 'dee', 'eve'].map(
  (name) => `${name}@example.com`,
) as [string, string, string, string, string, string];
const bank = 'bank@bank.example';
const phisher = 'phisher@evil.test';

let store: Awaited<ReturnType<typeof threadStore>>;
beforeAll(async () => {
  store = await threadStore(me);
});
afterAll(async () => {
  await store.close();
});

/** A mail received on `day`, known by the id `<key>@id`. */
const mail = (
  key: string,
  day: number,
  from: string,
  to: string[],
  more: Partial<Fixture> = {},
): Fixture => ({ key, day, from, to, ...more });
/** An answer to the first key, citing the others behind it. */
const re = (...keys: string[]) => ({ cites: keys.map((k) => `${k}@id`), subject: 'Re: Lunch' });
const own = { own: true };

/** Indexed as given; `known` are those the owner knows without having written to them here. */
const run = (mails: Fixture[], known?: string[]) => store.run(mails, known);
/** Indexed as given and the other way round: both must come to the same. */
const view = async (mails: Fixture[], known?: string[]) => {
  const result = await run(mails, known);
  expect(await run(mails.toReversed(), known), 'indexed the other way round').toEqual(result);
  return result;
};
const threads = async (mails: Fixture[], known?: string[]) => (await view(mails, known)).threads;

describe('who takes part', () => {
  it('is everyone a friend addressed when starting a group, and no one a stranger names', async () => {
    const group = [
      mail('ann', 0, ann, [me, bo]),
      mail('bo', 1, bo, [ann, me], re('ann')),
      mail('cy', 2, cy, [me, ann, dee], re('ann')),
      mail('dee', 3, dee, [me, cy], re('cy')),
    ];
    expect(await view(group)).toEqual({ threads: ['ann bo cy dee'], new: ['cy', 'dee'] });
  });

  it('grows by a member’s mail, unless that mail failed the sender check', async () => {
    const brought = (failed: boolean) => [
      mail('ann', 0, ann, [me]),
      mail('ann2', 1, ann, [me, dee], { ...re('ann'), failed }),
      mail('dee', 2, dee, [me, ann], re('ann2')),
    ];
    expect((await view(brought(false))).new).toEqual([]);
    expect((await view(brought(true))).new).toEqual(['ann2', 'dee']);
  });

  it('includes whom the owner writes to', async () => {
    const answered = [
      mail('ann', 0, ann, [me]),
      mail('cy', 1, cy, [me], re('ann')),
      mail('mine', 2, me, [cy], { ...re('cy'), ...own }),
    ];
    // Ann is somebody the owner knows: a stranger whose mail a friend answers past her is new.
    expect(await view(answered, [ann])).toEqual({ threads: ['ann cy mine'], new: [] });
  });

  it('does not call a mail new because its reply came first', async () => {
    const late = [mail('bo', 1, bo, [ann, me], re('ann')), mail('ann', 0, ann, [me, bo])];
    expect(await view(late)).toEqual({ threads: ['ann bo'], new: [] });
  });

  it('keeps a member’s forward in the conversation, with the one forwarded to', async () => {
    const forwarded = [
      mail('ann', 0, ann, [me, bo]),
      mail('fwd', 1, bo, [eve], { ...re('ann'), subject: 'Fwd: Lunch' }),
      mail('eve', 2, eve, [bo, me], re('fwd')),
    ];
    expect(await view(forwarded)).toEqual({ threads: ['ann eve fwd'], new: [] });
  });

  it('never marks a genuine mail from the owner’s address, nor lets it bring anyone in', async () => {
    const note = [
      mail('ann', 0, ann, [bo, me]),
      mail('self', 1, me, [ann, dee, me], re('ann')),
      mail('dee', 2, dee, [ann, me], re('self')),
    ];
    expect(await view(note)).toEqual({ threads: ['ann dee self'], new: ['dee'] });
  });
});

describe('what cannot be done to a conversation', () => {
  const two = [
    mail('friend', 0, ann, [me], { subject: 'Trip' }),
    mail('bank', 1, bank, [me], { subject: 'Statement' }),
  ];

  it('is drawn into one with another by citing both', async () => {
    const who = mail('who', 2, phisher, [me], re('friend', 'bank'));
    expect(await view([...two, who])).toEqual({ threads: ['bank', 'friend who'], new: ['who'] });
    // The owner's answer copies the stranger's references: still nothing is merged.
    const reply = mail('mine', 3, me, [phisher], { ...re('who', 'bank', 'friend'), ...own });
    expect(await threads([...two, who, reply])).toEqual(['bank', 'friend mine who']);
  });

  const talk = [
    mail('a1', 1, ann, [me]),
    mail('m1', 2, me, [ann], { ...re('a1'), ...own }),
    mail('a2', 3, ann, [me], re('m1', 'a1')),
  ];
  const thief = mail('X', 4, phisher, [me], { id: 'a1@id' });

  it.each([
    ['that arrives later', thief],
    ['that arrived first', { ...thief, day: 0 }],
    ['that failed the check', { ...thief, day: 0, failed: true }],
  ])('loses a reply to a claim of an id %s', async (_what, claim) => {
    expect(await view([...talk, claim])).toEqual({ threads: ['X', 'a1 a2 m1'], new: [] });
  });

  it('loses a member’s forward to a claim of the id it cites', async () => {
    const group = mail('a1', 1, ann, [me, bo]);
    const forward = mail('fwd', 2, bo, [eve], re('a1'));
    expect(await threads([group, forward, { ...thief, day: 0 }])).toEqual(['X', 'a1 fwd']);
    // A claim that names the forwarder too leaves it open: then nothing is joined.
    const naming = { ...thief, day: 0, to: [me, bo] };
    expect(await view([group, forward, naming])).toEqual({
      threads: ['X', 'a1', 'fwd'],
      new: [],
    });
  });

  it('is gathered by a mail that claims an id others cite', async () => {
    const replies = [
      mail('r1', 1, ann, [bo, me], re('gone')),
      mail('r2', 2, cy, [bo, me], { ...re('gone'), subject: 'Re: B' }),
    ];
    const claim = mail('claim', 5, phisher, [me], { id: 'gone@id' });
    expect(await threads([...replies, claim])).toEqual(['claim', 'r1', 'r2']);
    // Nor by one claiming to be the owner, although every reply is written to the owner.
    const forged = mail('claim', 5, me, [me], { id: 'gone@id', failed: true });
    expect(await threads([...replies, forged])).toEqual(['claim', 'r1', 'r2']);
  });

  it('is not left unmarked by a forged own address', async () => {
    const forged = mail('forged', 2, me, [me], { ...re('friend', 'bank'), failed: true });
    expect(await view([...two, forged])).toEqual({
      threads: ['bank', 'forged friend'],
      new: ['forged'],
    });
  });

  it('keeps a reply with the owner’s mail when a stranger reuses its id', async () => {
    const reused = [
      mail('mine', 0, me, [ann], own),
      mail('copy', 1, phisher, [me], { id: 'mine@id' }),
      mail('ann', 2, ann, [me], re('mine')),
    ];
    expect(await threads(reused)).toEqual(['ann mine', 'copy']);
  });
});

describe('a mail that arrives after its replies', () => {
  const replies = [
    mail('r1', 1, ann, [me, bo], re('root')),
    mail('r2', 2, me, [cy], { ...re('root'), ...own }),
  ];

  it('joins them, when it is what they answered', async () => {
    expect(await threads(replies)).toEqual(['r1', 'r2']);
    expect(await view([...replies, mail('root', 3, bo, [ann, me])])).toEqual({
      threads: ['r1 root', 'r2'],
      new: [],
    });
    // The owner's own, found in the Sent folder, was written to by neither and by both.
    const sent = mail('root', 3, me, [ann, cy], own);
    expect(
      await threads([...replies.map((r) => ({ ...r, to: r.key === 'r1' ? [me] : [cy] })), sent]),
    ).toEqual(['r1 r2 root']);
  });

  it('keeps one sender’s own follow-ups together, however late each parent comes', async () => {
    // As a folder of saved mail is read: by file name, so "10" is received before "2".
    const byName = Array.from({ length: 25 }, (_, i) => `p${i}`).sort();
    const chain = byName.map((key, at) => {
      const n = Number(key.slice(1));
      return mail(key, at, ann, [me], n ? re(`p${n - 1}`) : {});
    });
    expect((await threads(chain)).map((thread) => thread.split(' ').length)).toEqual([25]);
    // Fifty placements one by one: close to the usual limit when the whole suite runs.
  }, 30_000);

  it('survives mails that cite each other', async () => {
    const loop = [mail('a', 0, ann, [me], re('b')), mail('b', 1, bo, [me, ann], re('a'))];
    expect((await run(loop)).threads).toEqual(['a b']);
  });
});

describe('a reply without headers', () => {
  const root = mail('root', 0, ann, [me, bo]);
  const later = (from: string, more: Partial<Fixture> = {}, day = 5) =>
    threads([root, mail('s', day, from, [me], { subject: 'Re: Lunch', ...more })], [ann]);

  it('joins by subject for someone who takes part, within 30 days', async () => {
    expect(await later(ann)).toEqual(['root s']);
    expect(await later(bo, { subject: 'ส่งต่อ: Lunch' })).toEqual(['root s']);
    expect(await later(me, { own: true, to: [ann] })).toEqual(['root s']);
  });

  it.each([
    ['from someone outside', cy, {}],
    ['that names a participant in To or Cc', cy, { to: [me, ann] }],
    ['that failed the sender check', ann, { failed: true }],
    ['with no reply mark', ann, { subject: 'Lunch' }],
    ['with no subject', ann, { subject: 'Re:' }],
    ['of the owner to someone outside', me, { own: true, to: [cy] }],
  ])('stays apart: one %s', async (_what, from, more) => {
    expect(await later(from, more)).toEqual(['root', 's']);
  });

  it('takes no subject from a mail of somebody who takes no part', async () => {
    // The stranger's mail hangs in the friends' conversation, marked new, under another subject.
    const lunch = mail('a', 0, ann, [me, bo], { subject: 'Re: Lunch' });
    const stranger = mail('s', 1, cy, [me, bo], { cites: ['a@id'], subject: 'Roof' });
    const roof = mail('b', 2, bo, [me], { subject: 'Re: Roof' });
    expect(await threads([lunch, stranger, roof], [ann, bo])).toEqual(['a s', 'b']);
  });

  it('stays apart after 30 days, and picks the latest otherwise', async () => {
    expect(await later(ann, {}, 31)).toEqual(['root', 's']);
    const both = [root, mail('new', 18, ann, [me]), mail('s', 20, ann, [me], re())];
    expect(await threads(both, [ann])).toEqual(['new s', 'root']);
  });
});

describe('what the server itself knows', () => {
  it('hangs the owner’s reply under the mail it was written to answer', async () => {
    const written = [
      mail('ann', 0, ann, [me], { subject: 'Trip' }),
      mail('mine', 1, me, [ann], { own: true, answers: 'ann', subject: 'Different' }),
    ];
    expect((await run(written)).threads).toEqual(['ann mine']);
  });

  it('starts a new thread when one is full', async () => {
    const long = Array.from({ length: 202 }, (_, i) =>
      mail(`m${String(i).padStart(3, '0')}`, i / 100, ann, [me], {
        ...(i > 0 && re(`m${String(i - 1).padStart(3, '0')}`)),
      }),
    );
    const sizes = (await run(long)).threads.map((keys) => keys.split(' ').length);
    expect(sizes.toSorted((a, b) => b - a)).toEqual([200, 2]);
  }, 60_000);
});

describe('any order of indexing', () => {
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
  const people = [me, ann, bo, cy, dee];
  const some = () => people.filter(() => random(3) === 0);
  /** Small sets, dense in shared ids, subjects and people; receive times are fixed. */
  const set = () => {
    const size = 2 + random(9);
    return Array.from({ length: size }, (_, i) => {
      const from = pick(people);
      const mine = from === me && random(2) === 0;
      return mail(`m${i}`, random(40), from, some(), {
        id: random(6) === 0 ? 'shared@id' : `m${i}@id`,
        cites: random(3) === 0 ? [] : [pick(['shared@id', `m${random(size)}@id`, 'gone@id'])],
        subject: pick(['Lunch', 'Re: Lunch', 'Re: Trip', '']),
        failed: !mine && random(5) === 0,
        own: mine,
      });
    });
  };

  // Found by running the sets below by the thousand: two mails kept each other queued until the
  // limit was spent, and `m8` was never looked at again.
  it('follows a new mail up once, so that the mails after it are still reached', async () => {
    const mails = [
      mail('m2', 7, bo, [me, bo, cy, dee], { subject: 'Re: Trip' }),
      mail('m8', 35, dee, [bo, cy], { cites: ['m11@id'] }),
      mail('m0', 10, dee, [bo], { cites: ['shared@id'], subject: 'Re: Trip' }),
      mail('m4', 26, cy, [me, dee], { cites: ['m1@id'], subject: '', failed: true }),
      mail('m7', 39, bo, [ann], { cites: ['gone@id'], subject: '' }),
      mail('m3', 9, ann, [], { subject: 'Re: Lunch' }),
      mail('m10', 31, dee, [me], { cites: ['shared@id'] }),
      mail('m6', 25, cy, [], { subject: 'Re: Lunch' }),
      mail('m5', 0, bo, [cy], { cites: ['m4@id'], subject: '' }),
      mail('m12', 30, me, [bo, cy], { cites: ['gone@id'], own: true }),
      mail('m9', 11, dee, [ann, bo], { cites: ['m4@id'] }),
      mail('m1', 20, cy, [cy], { cites: ['m11@id'] }),
      mail('m11', 11, ann, [bo, cy], { cites: ['m4@id'] }),
    ];
    const inTime = mails.toSorted((a, b) => a.day - b.day || (a.key < b.key ? -1 : 1));
    expect(await run(mails)).toEqual(await run(inTime));
  });

  // The owner's reply came before the stranger's mail that claims what his friend's mail cites.
  it('finds what a reply without headers answers, though a later mail has since taken it in', async () => {
    const question = mail('m1', 16, bo, [dee], { cites: ['shared@id'] });
    const claim = { cites: ['gone@id'], id: 'shared@id' };
    const answer = mail('m2', 25, me, [bo], { ...claim, subject: 'Re: Lunch', own: true });
    const stranger = mail('m3', 28, dee, [bo], { ...claim, subject: 'Re: Trip' });
    const result = await run([question, stranger, answer]);
    expect(result.threads).toEqual(['m1 m2', 'm3']);
    expect(await run([question, answer, stranger])).toEqual(result);
  });

  it('gives the same conversations and marks', async () => {
    for (let round = 0; round < 60; round++) {
      const mails = set();
      const inTime = mails.toSorted((a, b) => a.day - b.day || (a.key < b.key ? -1 : 1));
      const want = await run(inTime);
      for (let order = 0; order < 3; order++) {
        const indexed = shuffled(mails);
        expect(await run(indexed), JSON.stringify(indexed)).toEqual(want);
      }
    }
  }, 120_000);
});
