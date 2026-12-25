/**
 * Indexes what has been taken in, oldest first, and makes anew what is not done: derived
 * by an earlier version, or in need of attention.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';
import { assignThread } from './chats.ts';
import { fault, lockOwner, rebuild } from './derived.ts';
import { type IndexDeps, indexDelivery } from './index-message.ts';
import { INDEX_VERSION } from './prepare.ts';

const BATCH = 50;
const DAY = 86_400_000;
/** The pauses before what failed is tried again, growing to the last. */
const PAUSES = [1000, 4000, 16_000, 64_000, 256_000, 1_024_000, 3_600_000];

/** One try at something; returns whether it is still not done. */
type Work = (deps: IndexDeps, id: string) => Promise<boolean>;
const index: Work = async (deps, id) => (await indexDelivery(deps, id)).attention;
const build: Work = async (deps, id) => (await rebuild(deps, id)) === 'attention';

/** Messages of one thread put in their conversations before others get their turn. */
const AT_ONCE = 10;
/** And so many threads before new mail is looked for again. */
const THREADS = 20;

/**
 * Puts mail that is in no conversation of Talk into one: what was taken in before they were
 * kept. A few threads at a time. One that cannot be is logged, added to `failed`, and left
 * until the next start. Returns how many threads it took on.
 */
export async function assignMissingChats(
  db: Db,
  log: Log,
  failed: Set<string> = new Set(),
): Promise<number> {
  const threads = await db
    .selectFrom('messages')
    .select(['owner_id', 'thread_id'])
    .distinct()
    .where('chat_id', 'is', null)
    .where(sql<boolean>`not (thread_id = any(${[...failed]}::uuid[]))`)
    .limit(THREADS)
    .execute();
  for (const { owner_id: ownerId, thread_id: threadId } of threads) {
    try {
      await db.transaction().execute(async (trx) => {
        await lockOwner(trx, ownerId);
        await assignThread(trx, ownerId, threadId, { most: AT_ONCE });
      });
    } catch (error) {
      failed.add(threadId);
      log.error(`the conversation of a thread could not be worked out: ${fault(error)}`);
    }
  }
  return threads.length;
}

/**
 * Runs until the signal; the message in hand is finished first. What keeps failing is tried
 * ever less often, at last hourly, and daily once it has failed for a day. Nothing is given
 * up, and a start, so also an update, tries all of it at once.
 */
export async function runIndexer(
  deps: IndexDeps,
  signal: AbortSignal,
  { idleMs = 1000, pauses = PAUSES }: { idleMs?: number; pauses?: number[] } = {},
): Promise<void> {
  /** What failed or needs attention: how often it was tried, and when it may be again. */
  const retries = new Map<string, { tries: number; at: number }>();
  const later = (id: string, failingSince?: Date | null) => {
    const tries = retries.get(id)?.tries ?? 0;
    const old = failingSince && Date.now() - failingSince.getTime() >= DAY;
    const pause = old ? DAY : (pauses[Math.min(tries, pauses.length - 1)] as number);
    retries.set(id, { tries: tries + 1, at: Date.now() + pause });
  };
  let done = 0;
  async function take(work: Work, id: string, failingSince?: Date | null): Promise<void> {
    if (signal.aborted) return;
    done++;
    try {
      if (await work(deps, id)) later(id, failingSince);
      else retries.delete(id);
    } catch (error) {
      deps.log.error(`indexing ${id} failed: ${fault(error)}`);
      later(id, failingSince);
    }
  }
  const resting = () => [...retries].filter(([, retry]) => retry.at > Date.now()).map(([id]) => id);

  async function pending(): Promise<void> {
    const skip = resting();
    let query = deps.db
      .selectFrom('deliveries')
      .select('id')
      .where('state', '=', 'pending')
      .orderBy('received_at')
      .limit(BATCH);
    // One parameter however many rest: a list of them would outgrow what a query may take.
    if (skip.length > 0) query = query.where(sql<boolean>`not (id = any(${skip}::uuid[]))`);
    for (const { id } of await query.execute()) await take(index, id);
  }

  async function waiting(): Promise<void> {
    const skip = resting();
    let query = deps.db
      .selectFrom('messages')
      .select('id')
      .where('derived', '=', 'waiting')
      .orderBy('received_at')
      .limit(BATCH);
    if (skip.length > 0) query = query.where(sql<boolean>`not (id = any(${skip}::uuid[]))`);
    for (const { id } of await query.execute()) await take(build, id);
  }

  /** One of what needs attention, whose pause is over: the one that has been due longest. */
  async function attention(starting: boolean): Promise<void> {
    const failed = [
      ...(await deps.db
        .selectFrom('deliveries')
        .select(['id', 'failing_since', 'received_at'])
        .where('state', '=', 'attention')
        .execute()
        .then((rows) => rows.map((row) => ({ ...row, work: index })))),
      ...(await deps.db
        .selectFrom('messages')
        .select(['id', 'failing_since', 'received_at'])
        .where('derived', '=', 'attention')
        .execute()
        .then((rows) => rows.map((row) => ({ ...row, work: build })))),
    ].sort((a, b) => a.received_at.getTime() - b.received_at.getTime());
    // What waits at the start is tried at once: an update may have put it right.
    const first = starting ? 0 : Date.now() + (pauses[0] as number);
    for (const { id } of failed) if (!retries.has(id)) retries.set(id, { tries: 0, at: first });
    const dueAt = (id: string) => retries.get(id)?.at ?? 0;
    const [due] = failed
      .filter(({ id }) => dueAt(id) <= Date.now())
      .sort((a, b) => dueAt(a.id) - dueAt(b.id));
    if (due) await take(due.work, due.id, due.failing_since);
  }

  const unplaced = new Set<string>();
  let upgraded = false;
  let starting = true;
  while (!signal.aborted) {
    done = 0;
    try {
      if (!upgraded) {
        await deps.db
          .updateTable('messages')
          .set({ derived: 'waiting' })
          .where('derived', '=', 'done')
          .where('index_version', '<', INDEX_VERSION)
          .execute();
        upgraded = true;
      }
      // New mail first, then what waits to be made anew, then one of what failed.
      await pending();
      if (done === 0) await waiting();
      // After new mail, so that an upgrade does not hold it back.
      done += await assignMissingChats(deps.db, deps.log, unplaced);
      if (done === 0) {
        await attention(starting);
        starting = false;
      }
    } catch (error) {
      deps.log.error(`the indexer could not look for mail: ${fault(error)}`);
    }
    if (done === 0) await sleep(idleMs, undefined, { signal }).catch(() => {});
  }
}
