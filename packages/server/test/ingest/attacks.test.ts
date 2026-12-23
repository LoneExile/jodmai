/** What a stranger can try against the conversations, found in review and kept. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Fixture, threadStore } from './thread-store.ts';

const me = 'me@example.org';
const ann = 'ann@example.com';
const bo = 'bo@example.com';
const list = 'list@lists.example';
const x = 'x@evil.test';

let store: Awaited<ReturnType<typeof threadStore>>;
beforeAll(async () => {
  store = await threadStore(me);
});
afterAll(async () => {
  await store.close();
});

const mail = (
  key: string,
  day: number,
  from: string,
  to: string[],
  more: Partial<Fixture> = {},
): Fixture => ({ key, day, from, to, subject: more.cites ? 'Re: Lunch' : 'Lunch', ...more });

/** The conversations, those of a flood (`f0`, `f1`, …) left out, and the marks. */
async function view(mails: Fixture[], known: string[] = []) {
  const result = await store.run(mails, known);
  const flood = (key: string) => /^f\d+$/.test(key);
  return {
    threads: result.threads.filter((keys) => !keys.split(' ').every(flood)),
    new: result.new.filter((key) => !flood(key)),
  };
}

const a1 = mail('a1', 1, ann, [me], { id: 'a1@id' });
const m1 = mail('m1', 2, me, [ann], { own: true, answers: 'a1', cites: ['a1@id'], id: 'm1@id' });
const a2 = mail('a2', 5, ann, [me], { cites: ['m1@id', 'a1@id'] });

describe('a stranger who reuses an id', () => {
  const claim = (day: number, to = [me]) => mail('X', day, x, to, { id: 'a1@id' });

  it.each([
    ['received after the genuine mail', [a1, m1, claim(3), a2]],
    ['received before it', [claim(0), a1, m1, a2]],
    ['received before it and indexed last', [a1, m1, a2, claim(0)]],
  ])('takes nothing out of the conversation: one %s', async (_when, mails) => {
    expect(await view(mails)).toEqual({ threads: ['X', 'a1 a2 m1'], new: [] });
  });

  const followUp = mail('a3', 6, ann, [me], { cites: ['a1@id'] });

  it.each([
    ['after the mail followed up', [a1, claim(3, [me, ann]), followUp]],
    ['before it', [claim(0, [me, ann]), a1, followUp]],
    ['before it and indexed last', [a1, followUp, claim(0, [me, ann])]],
  ])('gets no follow-up by naming its sender: a claim %s', async (_when, mails) => {
    expect(await view(mails)).toEqual({ threads: ['X', 'a1 a3'], new: [] });
  });

  it('gets no list reply by naming who replies', async () => {
    const onList = mail('a1', 1, ann, [list], { id: 'a1@id' });
    const reply = mail('b1', 4, bo, [list], { cites: ['a1@id'] });
    expect((await view([onList, reply])).threads).toEqual(['a1 b1']);
    const claimed = [onList, claim(3, [me, bo]), reply];
    // Whom the owner does not know is as likely as the stranger: nothing is joined.
    expect((await view(claimed)).threads).toEqual(['X', 'a1', 'b1']);
    expect((await view(claimed, [ann])).threads).toEqual(['X', 'a1 b1']);
  });

  const group = mail('a1', 100, ann, [me, bo], { id: 'a1@id' });
  const replyAll = mail('b1', 101, bo, [ann, me], { cites: ['a1@id'] });

  it('cannot use up the places of others by claiming it over and over', async () => {
    const sent = mail('mS', 102, me, [ann, bo], { own: true, cites: ['a1@id'] });
    const flood = Array.from({ length: 30 }, (_, i) =>
      mail(`f${i}`, i, x, [me, ann, bo], { id: 'a1@id' }),
    );
    expect(await view([...flood, group, replyAll, sent])).toEqual({
      threads: ['a1 b1 mS'],
      new: [],
    });
  }, 60_000);

  it('gains nothing by forging a friend who claims it first', async () => {
    const forged = mail('F', 0, ann, [me], { id: 'a1@id', failed: true });
    expect(await view([forged, group, replyAll])).toEqual({ threads: ['F', 'a1 b1'], new: [] });
  });

  it('gets nothing where the genuine claim failed the check and his passed', async () => {
    const unchecked = { ...a1, failed: true };
    const follow = { ...followUp, failed: true };
    // Neither may win: the follow-up stands alone.
    expect((await view([unchecked, claim(3, [me, ann]), follow])).threads).toEqual([
      'X',
      'a1',
      'a3',
    ]);
  });
});

describe('a reply without headers', () => {
  const headerless = mail('a9', 6, ann, [me], { subject: 'Re: Lunch' });

  it('does not join a thread a stranger started, even one that names its sender', async () => {
    expect((await view([a1, m1, headerless])).threads).toEqual(['a1 a9 m1']);
    const theirs = mail('X', 3, x, [me, ann]);
    expect((await view([a1, m1, theirs, headerless])).threads).toEqual(['X', 'a1 a9 m1']);
    // Nor when the owner has not yet answered anything.
    expect((await view([a1, theirs, headerless], [ann])).threads).toEqual(['X', 'a1 a9']);
  });

  it('joins no thread before the owner knows its sender', async () => {
    expect((await view([a1, headerless])).threads).toEqual(['a1', 'a9']);
  });

  it('prefers the thread the owner wrote in to a later one of the same subject', async () => {
    const theirs = mail('b', 3, bo, [me, ann]);
    expect((await view([a1, m1, theirs, headerless], [bo])).threads).toEqual(['a1 a9 m1', 'b']);
  });
});

describe('a thread a stranger fills', () => {
  it('splits and hides nothing', async () => {
    const flood = Array.from({ length: 199 }, (_, i) =>
      mail(`f${i}`, 2 + i / 1000, x, [me], { cites: ['a1@id'] }),
    );
    const late = mail('a2', 4, ann, [me], { cites: ['a1@id'] });
    const mine = mail('m2', 5, me, [ann], { own: true, answers: 'a2', cites: ['a2@id'] });
    const result = await store.run([a1, ...flood, late, mine]);
    expect(result.threads.map((keys) => keys.split(' ').length).toSorted()).toEqual([2, 200]);
    expect(result.threads).toContain('a2 m2');
    expect(result.new).toHaveLength(199);
  }, 120_000);
});
