/**
 * What no stranger can do, whatever he writes into his headers: stand unmarked beside a
 * friend's mail, or move the owner's mail to another conversation. Sets of mail are made
 * from a number, so that whichever one breaks this can be kept.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Fixture, threadStore } from './thread-store.ts';

const [me, ann, bo, x, y] = ['me', 'ann', 'bo', 'x', 'y'].map((name) => `${name}@example.com`) as [
  string,
  string,
  string,
  string,
  string,
];
const FRIENDS = [ann, bo];
const STRANGERS = [x, y];

/** Sets that once broke one of the two, and stay. */
const FOUND: number[] = [495];
/** More of them, and others, when hunting: how many, and from which number on. */
const ROUNDS = Number(process.env.STRANGER_ROUNDS ?? 150);
const FIRST = Number(process.env.STRANGER_FIRST ?? 1);

let store: Awaited<ReturnType<typeof threadStore>>;
beforeAll(async () => {
  store = await threadStore(me);
});
afterAll(async () => {
  await store.close();
});

/** Numbers from a seed (mulberry32). */
function dice(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return {
    below,
    pick: <T>(list: T[]) => list[below(list.length)] as T,
    some: <T>(list: T[]) => list.filter(() => next() < 0.45),
  };
}

/**
 * Some other order of indexing. A reply written here is never indexed before the mail it
 * answered: it was written because that mail was there.
 */
function shuffled(mails: Fixture[], seed: number): Fixture[] {
  const { pick } = dice(seed + 1_000_000);
  const order: Fixture[] = [];
  while (order.length < mails.length) {
    const ready = mails.filter(
      (mail) =>
        !order.includes(mail) &&
        (!mail.answers || order.some((other) => other.key === mail.answers)),
    );
    order.push(pick(ready));
  }
  return order;
}

/** Mails in the order they come in: friends answer what reached them, strangers anything. */
function set(seed: number): Fixture[] {
  const { below, pick, some } = dice(seed);
  const ghosts = ['ghost1@x', 'ghost2@x', 'ghost3@x'];
  const mails: Fixture[] = [];
  const reached = (who: string) =>
    mails.filter((mail) => mail.from === who || mail.to.includes(who));
  const subject = () => pick(['Lunch', 'Re: Lunch', 'Re: Roof']);
  const count = 4 + below(8);
  for (let day = 0; day < count; day++) {
    const key = `m${String(day).padStart(2, '0')}`;
    const kind = below(10);
    if (kind < 3) {
      const from = pick(FRIENDS);
      const to = [me, ...some(FRIENDS.filter((friend) => friend !== from))];
      const seen = reached(from);
      // What a friend cites he has had: a mail that reached him, or one the owner has not.
      const cited = below(3) === 0 ? [pick(ghosts)] : seen.length ? [pick(seen).id as string] : [];
      const cites = below(3) === 0 ? [] : cited;
      mails.push({ key, day, from, to, id: `${key}@id`, cites, subject: subject() });
    } else if (kind < 7) {
      // Every header is his to choose: whom he names, what he calls his mail and cites.
      const from = pick(STRANGERS);
      const to = some([me, ann, bo, x, y]);
      if (!to.includes(me)) to.push(me);
      const ids = [...mails.map((mail) => mail.id as string), ...ghosts];
      const id = below(2) === 0 ? pick(ids) : `${key}@id`;
      const cites = [...new Set(some([pick(ids), pick(ids)]))];
      mails.push({ key, day, from, to, id, cites, subject: subject() });
    } else if (kind < 9 && mails.length > 0) {
      // The owner answers a mail that is there, to whoever sent it.
      const answered = pick(mails);
      const others = answered.to.filter((to) => to !== me && below(2) === 0);
      const to = answered.from === me ? answered.to : [answered.from, ...others];
      mails.push({
        key,
        day,
        from: me,
        to,
        own: true,
        answers: answered.key,
        id: `${key}@id`,
        cites: [answered.id as string],
        subject: subject(),
      });
    } else {
      // Or writes anew, to a friend.
      mails.push({ key, day, from: me, to: [pick(FRIENDS)], own: true, id: `${key}@id` });
    }
  }
  return mails;
}

type Result = Awaited<ReturnType<typeof store.run>>;

/** Strangers who stand unmarked beside a friend's mail, without the owner's word. */
function unmarked(mails: Fixture[], { threads, new: marked }: Result): string[] {
  const written = new Set(mails.filter((mail) => mail.own).flatMap((mail) => mail.to));
  return threads.flatMap((thread) => {
    const keys = thread.split(' ');
    const held = mails.filter((mail) => keys.includes(mail.key));
    if (!held.some((mail) => FRIENDS.includes(mail.from))) return [];
    const earliest = held.toSorted((a, b) => a.day - b.day)[0];
    return (
      held
        .filter((mail) => STRANGERS.includes(mail.from) && !marked.includes(mail.key))
        .filter((mail) => !held.some((other) => other.own && other.to.includes(mail.from)))
        // Somebody the owner writes to is no stranger in what he himself began, and whom such
        // a one addresses takes part.
        .filter((mail) => !(mail.from === earliest?.from && written.has(mail.from)))
        .filter(
          (mail) => !held.some((other) => written.has(other.from) && other.to.includes(mail.from)),
        )
        .map((mail) => `${mail.key} in [${thread}]`)
    );
  });
}

/** Indexed as they come in: the conversations of the owner's mails after each step. */
async function inTurn(mails: Fixture[]): Promise<string[]> {
  await store.run([], FRIENDS.concat(mails.flatMap((mail) => (mail.own ? mail.to : []))));
  const moved: string[] = [];
  const at = new Map<string, string>();
  for (const mail of mails) {
    await store.add(mail);
    const rows = await store.db
      .selectFrom('messages')
      .select(['fingerprint', 'thread_id'])
      .where('mine', '=', true)
      .where('direction', '=', 'out')
      .execute();
    for (const { fingerprint, thread_id } of rows) {
      const before = at.get(fingerprint);
      if (before && before !== thread_id && !mail.own) moved.push(`${fingerprint} by ${mail.key}`);
      at.set(fingerprint, thread_id);
    }
  }
  return moved;
}

describe('a stranger who chooses his headers', () => {
  const seeds = [...FOUND, ...Array.from({ length: ROUNDS }, (_, i) => FIRST + i)];

  it(
    'is never unmarked beside a friend, and never moves the owner’s mail',
    async () => {
      const broken: string[] = [];
      for (const seed of seeds) {
        const mails = set(seed);
        const moved = await inTurn(mails);
        const inOrder = await store.run(mails, FRIENDS);
        const inAnyOrder = await store.run(shuffled(mails, seed), FRIENDS);
        const found = [
          ...moved.map((what) => `moved ${what}`),
          ...unmarked(mails, inOrder).map((what) => `unmarked ${what}`),
          ...unmarked(mails, inAnyOrder).map((what) => `unmarked out of order ${what}`),
          ...(JSON.stringify(inOrder) === JSON.stringify(inAnyOrder) ? [] : ['order']),
        ];
        if (found.length > 0) broken.push(`seed ${seed}: ${found.join('; ')}`);
        if (broken.length >= 10) break;
      }
      expect(broken).toEqual([]);
    },
    120_000 + ROUNDS * 4_000,
  );
});
