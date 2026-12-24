/** Takes a message in: its bytes are stored first, then the row that says they are here. */
import type { Inbound } from '@jodmai/providers/types';
import type { Insertable } from 'kysely';
import { type BlobStore, hashOf } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import type { DB } from '../db/schema.ts';

export type AcceptDeps = { db: Db; blobs: BlobStore };
export type Accepted = { deliveryId: string; duplicate: boolean };

type NewDelivery = Omit<Insertable<DB['deliveries']>, 'blob'>;

async function accept(
  { db, blobs }: AcceptDeps,
  delivery: NewDelivery,
  read: () => Promise<Uint8Array>,
): Promise<Accepted> {
  const find = () =>
    db
      .selectFrom('deliveries')
      .select(['id', 'blob'])
      // What another account holds is no copy of this.
      .where('owner_id', '=', delivery.owner_id)
      .where('source_key', '=', delivery.source_key)
      .executeTakeFirst();
  const known = await find();
  if (known) {
    // The files may be older than the database, after a restore.
    if (!(await blobs.has(known.blob))) await blobs.put(await read());
    return { deliveryId: known.id, duplicate: true };
  }
  const { sha256, size } = await blobs.put(await read());
  const inserted = await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('blobs')
      .values({ sha256, size, unused_since: null })
      .onConflict((conflict) => conflict.column('sha256').doUpdateSet({ unused_since: null }))
      .execute();
    return trx
      .insertInto('deliveries')
      .values({ ...delivery, blob: sha256 })
      .onConflict((conflict) => conflict.columns(['owner_id', 'source_key']).doNothing())
      .returning('id')
      .executeTakeFirst();
  });
  if (inserted) return { deliveryId: inserted.id, duplicate: false };
  // The same message was offered twice at once, and the other offer was quicker.
  const other = (await find()) as { id: string };
  return { deliveryId: other.id, duplicate: true };
}

const stored = (value: string) => value.replaceAll('\0', '');

/** For mail that arrived. The caller acknowledges it only after this returns. */
export function acceptInbound(deps: AcceptDeps, ownerId: string, m: Inbound): Promise<Accepted> {
  const delivery = {
    owner_id: ownerId,
    source_key: m.key,
    envelope_from: stored(m.from),
    envelope_to: stored(m.to),
    received_at: m.receivedAt,
    spf: m.auth?.spf ?? 'unknown',
    dkim: m.auth?.dkim ?? 'unknown',
    dmarc: m.auth?.dmarc ?? 'unknown',
    spam: m.spam ?? null,
  };
  return accept(deps, delivery, () => m.raw());
}

/** For imported mail: one delivery for each folder a message is found in. */
export function acceptImport(
  deps: AcceptDeps,
  ownerId: string,
  raw: Uint8Array,
  source: { folder: string; fromSent: boolean; importId?: string },
  at: Date,
): Promise<Accepted> {
  const delivery = {
    owner_id: ownerId,
    source_key: `import:${hashOf(raw)}:${source.folder}`,
    envelope_from: null,
    envelope_to: null,
    received_at: at,
    spf: 'unknown' as const,
    dkim: 'unknown' as const,
    dmarc: 'unknown' as const,
    spam: null,
    folder: source.folder,
    from_sent: source.fromSent,
    import_id: source.importId ?? null,
  };
  return accept(deps, delivery, async () => raw);
}
