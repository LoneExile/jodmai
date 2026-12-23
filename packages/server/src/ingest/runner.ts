/** Indexes whatever has been taken in and is not yet shown, oldest first. */
import { setTimeout as sleep } from 'node:timers/promises';
import { fault, type IndexDeps, indexDelivery } from './index-message.ts';

const BATCH = 50;
const RETRY = 60_000;

/** Runs until the signal; the message in hand is finished first. */
export async function runIndexer(
  deps: IndexDeps,
  signal: AbortSignal,
  idleMs = 1000,
): Promise<void> {
  /** Deliveries that failed, and when each may be tried again. */
  const waiting = new Map<string, number>();
  /** What needed attention at the start, tried once more when there is no new mail. */
  let again: string[] | undefined;
  while (!signal.aborted) {
    let done = 0;
    try {
      // An update restarts the server, and may have put right what went wrong.
      again ??= (
        await deps.db
          .selectFrom('deliveries')
          .select('id')
          .where('state', '=', 'attention')
          .orderBy('received_at')
          .execute()
      ).map((row) => row.id);
      for (const [id, until] of waiting) if (until <= Date.now()) waiting.delete(id);
      let pending = deps.db
        .selectFrom('deliveries')
        .select('id')
        .where('state', '=', 'pending')
        .orderBy('received_at')
        .limit(BATCH);
      if (waiting.size > 0) pending = pending.where('id', 'not in', [...waiting.keys()]);
      for (const { id } of await pending.execute()) {
        if (signal.aborted) break;
        try {
          await indexDelivery(deps, id);
          done++;
        } catch (error) {
          deps.log.error(`indexing delivery ${id} failed: ${fault(error)}`);
          waiting.set(id, Date.now() + RETRY);
        }
      }
      const retried = done === 0 && !signal.aborted ? again.shift() : undefined;
      if (retried) {
        done++;
        await indexDelivery(deps, retried);
      }
    } catch (error) {
      deps.log.error(`the indexer could not look for mail: ${fault(error)}`);
    }
    if (done === 0) await sleep(idleMs, undefined, { signal }).catch(() => {});
  }
}
