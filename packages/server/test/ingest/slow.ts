/**
 * For the race test, loaded ahead of the real command and the real server: queries held up
 * here and there, a fault now and then, and a server that looks for mail all the time.
 */
import { writeSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import timers from 'node:timers/promises';
import pg from 'pg';

const { SLOW_QUERIES, FAIL_LABELS_EVERY, EAGER } = process.env;
const sleep = timers.setTimeout;
const query = pg.Client.prototype.query as (...args: unknown[]) => unknown;
let labels = 0;
let taken = 0;

pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
  if (typeof args.at(-1) === 'function') return query.apply(this, args);
  const [first] = args;
  const text = typeof first === 'string' ? first : (first as { text: string }).text;
  if (text.startsWith('select pg_advisory_xact_lock')) taken++;
  if (FAIL_LABELS_EVERY && text.startsWith('insert into "message_labels"')) {
    // The first of all, so that whatever this process takes in hand, a retry follows.
    if (labels++ % Number(FAIL_LABELS_EVERY) === 0) {
      return Promise.reject(new Error('a fault made for the test'));
    }
  }
  if (SLOW_QUERIES && Math.random() < 0.1) {
    return sleep(Math.random() * 20).then(() => query.apply(this, args));
  }
  return query.apply(this, args);
} as typeof pg.Client.prototype.query;

if (EAGER) {
  // The indexer's idle second becomes two milliseconds.
  timers.setTimeout = ((ms: number, ...rest: []) =>
    sleep(ms === 1000 ? 2 : ms, ...rest)) as typeof sleep;
  syncBuiltinESMExports();
}

// What this process took in hand, for the test to see that both really did.
process.on('exit', () => writeSync(1, `taken ${taken}\n`));
