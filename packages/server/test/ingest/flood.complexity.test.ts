import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Fixture, threadStore } from './thread-store.ts';

const me = 'me@example.com';
const phisher = 'phisher@evil.test';
const MAILS = 10_000;

let store: Awaited<ReturnType<typeof threadStore>>;
beforeAll(async () => {
  store = await threadStore(me);
});
afterAll(async () => {
  await store.close();
});

/**
 * Everything a stranger can do to make placing a mail expensive: long chains, one id
 * claimed by thousands, one subject for thousands of replies, new recipients on each.
 */
const flood = (i: number): Fixture => ({
  key: `f${String(i).padStart(5, '0')}`,
  day: i / 1000,
  from: phisher,
  to: [me, `a${i}@evil.test`, `b${i}@evil.test`],
  id: i % 3 === 0 ? 'same@id' : `f${i}@id`,
  cites: i % 4 === 0 ? [] : [`f${i - 1}@id`, 'same@id', `f${i - 2}@id`],
  subject: i % 2 === 0 ? 'Re: hi' : `Re: hi ${i % 50}`,
});

const percentile = (times: number[], p: number) =>
  times.toSorted((a, b) => a - b)[Math.floor(times.length * p)] as number;

describe('ten thousand mails from one stranger', () => {
  it('cost each about the same, in bounded memory, and leave a friend alone', async () => {
    await store.know(['ann@example.com']);
    await store.add({ key: 'friend', day: -1, from: 'ann@example.com', to: [me] });
    const started = Date.now();
    const times: number[] = [];
    const memory = process.memoryUsage().heapUsed;
    let peak = memory;
    for (let i = 0; i < MAILS; i++) {
      const before = Date.now();
      await store.add(flood(i));
      times.push(Date.now() - before);
      if (i % 500 === 0) peak = Math.max(peak, process.memoryUsage().heapUsed);
    }
    const seconds = (Date.now() - started) / 1000;
    const early = percentile(times.slice(500, 2500), 0.5);
    const late = percentile(times.slice(-2000), 0.5);
    console.log(
      `${MAILS} mails in ${seconds} s; median ${early} ms early, ${late} ms late, ` +
        `p99 ${percentile(times, 0.99)} ms; heap +${Math.round((peak - memory) / 2 ** 20)} MiB`,
    );
    expect(late).toBeLessThan(early * 3 + 10);
    expect(seconds).toBeLessThan(600);
    expect(peak - memory).toBeLessThan(400 * 2 ** 20);

    // The friend's reply without headers still finds its thread among all of that.
    await store.add({
      key: 'reply',
      day: 11,
      from: 'ann@example.com',
      to: [me],
      subject: 'Re: Lunch',
    });
    const rows = await store.db
      .selectFrom('messages')
      .select(['fingerprint', 'thread_id'])
      .where('fingerprint', 'in', ['friend', 'reply'])
      .execute();
    expect(new Set(rows.map((row) => row.thread_id)).size).toBe(1);
    const sizes = await store.db
      .selectFrom('messages')
      .select((eb) => eb.fn.countAll<number>().as('size'))
      .groupBy('thread_id')
      .execute();
    expect(Math.max(...sizes.map((s) => s.size))).toBeLessThanOrEqual(200);
  }, 900_000);
});
