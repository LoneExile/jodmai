/** Indexes whatever has been taken in and is not yet shown, oldest first. */
import { setTimeout as sleep } from 'node:timers/promises';
import { fault, type IndexDeps, indexDelivery } from './index-message.ts';

const BATCH = 50;
const DAY = 86_400_000;
/** The pauses before what failed is tried again, growing to the last. */
const PAUSES = [1000, 4000, 16_000, 64_000, 256_000, 1_024_000, 3_600_000];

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
  async function take(id: string, failingSince?: Date | null): Promise<void> {
    try {
      if ((await indexDelivery(deps, id)).attention) later(id, failingSince);
      else retries.delete(id);
    } catch (error) {
      deps.log.error(`indexing delivery ${id} failed: ${fault(error)}`);
      later(id, failingSince);
    }
  }

  let starting = true;
  while (!signal.aborted) {
    let done = 0;
    try {
      const resting = [...retries].filter(([, retry]) => retry.at > Date.now()).map(([id]) => id);
      let pending = deps.db
        .selectFrom('deliveries')
        .select('id')
        .where('state', '=', 'pending')
        .orderBy('received_at')
        .limit(BATCH);
      if (resting.length > 0) pending = pending.where('id', 'not in', resting);
      for (const { id } of await pending.execute()) {
        if (signal.aborted) break;
        await take(id);
        done++;
      }
      // New mail first; then one of those that need attention, if its pause is over.
      if (done === 0) {
        const attention = await deps.db
          .selectFrom('deliveries')
          .select(['id', 'failing_since'])
          .where('state', '=', 'attention')
          .orderBy('received_at')
          .execute();
        // What waits at the start is tried at once: an update may have put it right.
        const first = starting ? 0 : Date.now() + (pauses[0] as number);
        for (const { id } of attention) {
          if (!retries.has(id)) retries.set(id, { tries: 0, at: first });
        }
        starting = false;
        const due = attention.find(({ id }) => (retries.get(id)?.at ?? 0) <= Date.now());
        if (due) {
          await take(due.id, due.failing_since);
          done++;
        }
      }
    } catch (error) {
      deps.log.error(`the indexer could not look for mail: ${fault(error)}`);
    }
    if (done === 0) await sleep(idleMs, undefined, { signal }).catch(() => {});
  }
}
