/**
 * `jodmai resync`: goes over the copies the provider still holds of mail already taken, and
 * brings back what this mailbox does not have: after a restore, what arrived since the backup.
 * The server does the same each time it starts.
 */
import type { InboundSource } from '@jodmai/providers/types';
import { type AcceptDeps, acceptInbound } from '../ingest/accept.ts';
import { fault } from '../ingest/derived.ts';
import type { Log } from '../log.ts';

export type ResyncDeps = AcceptDeps & { source: InboundSource; log: Log };

export async function resync(
  deps: ResyncDeps,
  ownerId: string,
  signal?: AbortSignal,
): Promise<{ restored: number; failed: number }> {
  const kept = (await deps.source.kept?.()) ?? [];
  const received = await deps.db
    .selectFrom('deliveries')
    .select(['source_key', 'blob', 'state', 'message_ref'])
    .where('owner_id', '=', ownerId)
    .where('folder', 'is', null)
    .execute();
  const known = new Map(received.map((delivery) => [delivery.source_key, delivery]));
  let restored = 0;
  let failed = 0;
  for (const { key, open } of kept) {
    if (signal?.aborted) break;
    const held = known.get(key);
    // Mail the owner removed for good: its record stays so that no copy of it comes back,
    // and its bytes least of all, once they are dropped.
    if (held && held.state === 'indexed' && held.message_ref === null) continue;
    try {
      // A row from the backup whose bytes are gone gets them back.
      if (held && (await deps.blobs.has(held.blob))) continue;
      await acceptInbound(deps, ownerId, await open());
      restored++;
    } catch (error) {
      failed++;
      deps.log.error(`bringing back ${key} failed: ${fault(error)}`);
    }
  }
  return { restored, failed };
}

export async function resyncCommand(deps: ResyncDeps, ownerId: string): Promise<number> {
  const { restored, failed } = await resync(deps, ownerId);
  deps.log.info(`brought back ${restored}; ${failed} could not be read`);
  return failed > 0 ? 1 : 0;
}
