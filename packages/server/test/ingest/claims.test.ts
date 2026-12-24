/**
 * A stranger claims an id somebody cited and cites a friend, so as to be carried, or to
 * carry what the owner wrote, into the friend's conversation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Fixture, threadStore } from './thread-store.ts';

const [me, ann, bo, x] = ['me', 'ann', 'bo', 'x'].map((name) => `${name}@example.com`) as [
  string,
  string,
  string,
  string,
];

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
): Fixture => ({ key, day, from, to, subject: more.cites ? 'Re: Roof' : 'Roof', ...more });

// Ann's own conversation with the owner; the stranger knows one of its ids.
const a1 = mail('a1', 1, ann, [me], { subject: 'Lunch' });
const m1 = mail('m1', 2, me, [ann], {
  own: true,
  answers: 'a1',
  cites: ['a1@id'],
  subject: 'Re: Lunch',
});
/** His first mail, citing an id nobody has yet; the owner answers it. */
const s1 = (to: string[]) => mail('s1', 3, x, to, { cites: ['ghost@x'] });
const reply = mail('mx', 4, me, [x], { own: true, answers: 's1', cites: ['s1@id'] });
/** Then he takes that id and cites Ann. */
const s2 = mail('s2', 5, x, [me], { id: 'ghost@x', cites: ['a1@id'] });
const s3 = mail('s3', 6, x, [me], { cites: ['a1@id'] });

describe('a stranger with a mail of his own for the id', () => {
  const kept = { threads: ['a1 m1 s2 s3', 'mx s1'], new: ['s2', 's3'] };

  it.each([
    ['as it comes in', [a1, m1, s1([me]), reply, s2, s3]],
    [
      'naming himself as well, so that the reply was written to him',
      [a1, m1, s1([me, x]), reply, s2, s3],
    ],
    ['with the second mail indexed first', [a1, m1, s2, s1([me]), reply, s3]],
    ['with the owner’s reply indexed last', [a1, m1, s2, s3, s1([me]), reply]],
  ])('moves nothing of the owner’s and stays new: %s', async (_how, mails) => {
    expect(await store.run(mails, [ann])).toEqual(kept);
  });

  it('carries no friend’s reply along into another conversation', async () => {
    const invoice = mail('k1', 1, bo, [me], { subject: 'Invoice' });
    const first = mail('s1', 3, x, [me, ann], { cites: ['ghost@x'] });
    const answer = mail('a9', 4, ann, [x, me], { cites: ['s1@id'] });
    const second = mail('s2', 5, x, [me], { id: 'ghost@x', cites: ['k1@id'] });
    for (const mails of [
      [invoice, first, answer, second],
      [invoice, second, first, answer],
    ]) {
      expect(await store.run(mails, [ann, bo])).toEqual({
        threads: ['a9 s1', 'k1 s2'],
        new: ['s2'],
      });
    }
  });
});
