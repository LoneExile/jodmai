/**
 * What strangers cannot disturb. Friends cite only mail of friends and of the owner that
 * reached them, so with every stranger's mail taken away the conversations of the owner and his
 * friends, and the marks in them, must come out the same. Sets of mail are made from a number,
 * so that whichever one breaks this can be kept.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { dice, type Fixture, threadStore } from './thread-store.ts';

const [me, ann, bo, cy, x, y] = ['me', 'ann', 'bo', 'cy', 'x', 'y'].map(
  (name) => `${name}@example.com`,
) as [string, string, string, string, string, string];
const FRIENDS = [ann, bo, cy];
const STRANGERS = [x, y];

/** Sets that once broke it, and stay. */
const FOUND: number[] = [107, 137, 139, 280, 372, 374, 391];
/** More of them, and others, when hunting: how many, and from which number on. */
const ROUNDS = Number(process.env.STRANGER_ROUNDS ?? 100);
const FIRST = Number(process.env.STRANGER_FIRST ?? 1);

let store: Awaited<ReturnType<typeof threadStore>>;
beforeAll(async () => {
  store = await threadStore(me);
});
afterAll(async () => {
  await store.close();
});

/** The mail of one set, and the keys of what is the owner's and his friends'. */
function set(seed: number): { mails: Fixture[]; own: Set<string> } {
  const { below, pick, some } = dice(seed);
  const mails: Fixture[] = [];
  const own = new Set<string>();
  const subject = () => pick(['Lunch', 'Re: Lunch', 'Re: Roof', 'Roof']);
  const ghosts = ['ghost1@x', 'ghost2@x'];
  const count = 5 + below(8);
  for (let day = 0; day < count; day++) {
    const key = `m${String(day).padStart(2, '0')}`;
    const kind = below(12);
    const theirs = mails.filter((mail) => own.has(mail.key));
    if (kind < 4) {
      const from = pick(FRIENDS);
      const to = [me, ...some(FRIENDS.filter((friend) => friend !== from))];
      const seen = theirs.filter((mail) => mail.from === from || mail.to.includes(from));
      const cites = seen.length && below(3) !== 0 ? [pick(seen).id as string] : [];
      mails.push({ key, day, from, to, id: `${key}@id`, cites, subject: subject() });
      own.add(key);
    } else if (kind < 6 && theirs.length > 0) {
      const answered = pick(theirs);
      const others = answered.to.filter((t) => t !== me && below(2) === 0);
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
      own.add(key);
    } else if (kind < 7) {
      mails.push({ key, day, from: me, to: [pick(FRIENDS)], own: true, id: `${key}@id` });
      own.add(key);
    } else {
      // A stranger: under his own address, or a friend's or the owner's that fails the check.
      const forged = below(4) === 0;
      const from = forged ? pick([me, ...FRIENDS]) : pick(STRANGERS);
      const to = some([me, ann, bo, cy, x, y]);
      if (!to.includes(me)) to.push(me);
      const ids = mails.map((mail) => mail.id as string);
      const known = ids.length ? ids : ghosts;
      const borrowed = ids.length && below(2) === 0 ? pick(ids) : null;
      const id = borrowed ?? (below(4) === 0 ? pick(ghosts) : `${key}@id`);
      const cites = [...new Set(some([pick(known), pick(below(2) === 0 ? ghosts : known)]))];
      const mail = { key, day, from, to, id, cites, subject: subject() };
      mails.push(forged ? { ...mail, failed: true } : mail);
    }
  }
  return { mails, own };
}

type Result = Awaited<ReturnType<typeof store.run>>;

/** The conversations and marks as far as the given mails go. */
const seen = ({ threads, new: marked }: Result, keys: Set<string>) => ({
  threads: threads
    .map((thread) =>
      thread
        .split(' ')
        .filter((key) => keys.has(key))
        .join(' '),
    )
    .filter(Boolean)
    .sort(),
  new: marked.filter((key) => keys.has(key)),
});

const seeds = [...FOUND, ...Array.from({ length: ROUNDS }, (_, i) => FIRST + i)];

it(
  'strangers change no conversation and no mark of mail that is not theirs',
  async () => {
    const broken: number[] = [];
    for (const seed of seeds) {
      const { mails, own } = set(seed);
      const alone = await store.run(
        mails.filter((mail) => own.has(mail.key)),
        FRIENDS,
      );
      const among = await store.run(mails, FRIENDS);
      if (JSON.stringify(seen(among, own)) !== JSON.stringify(seen(alone, own))) broken.push(seed);
      if (broken.length >= 10) break;
    }
    expect(broken).toEqual([]);
  },
  120_000 + ROUNDS * 2_000,
);
