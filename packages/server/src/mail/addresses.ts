/** The addresses that are "me", for one owner. */
import { addressKey, parseAddress } from '@jodmai/core/address';
import type { Db } from '../db/client.ts';
import type { AddressKind } from '../db/schema.ts';
import { lockOwner } from '../ingest/derived.ts';
import { unplaceOwn } from './people.ts';

const COLUMNS = [
  'address',
  'kind',
  'can_send as canSend',
  'enabled',
  'display_name as displayName',
  'signature',
] as const;

export function listAddresses(db: Db, ownerId: string) {
  return db
    .selectFrom('addresses')
    .select(COLUMNS)
    .where('owner_id', '=', ownerId)
    .orderBy('address')
    .execute();
}

/**
 * The first own address is the primary one. An `external` address is one I used
 * elsewhere: mail from it is mine, and nothing is sent from it.
 */
export async function addAddress(db: Db, ownerId: string, input: string, external: boolean) {
  const parsed = parseAddress(input);
  if (!parsed) return { status: 'invalid' as const };
  const primary = await db
    .selectFrom('addresses')
    .select('address')
    .where('owner_id', '=', ownerId)
    .where('kind', '=', 'primary')
    .executeTakeFirst();
  const kind: AddressKind = external ? 'external' : primary ? 'alias' : 'primary';
  const insert = (as: AddressKind) =>
    db.transaction().execute(async (trx) => {
      await lockOwner(trx, ownerId);
      const made = await trx
        .insertInto('addresses')
        .values({
          address: addressKey(parsed.address),
          owner_id: ownerId,
          kind: as,
          can_send: !external,
        })
        .onConflict((conflict) => conflict.column('address').doNothing())
        .returning(COLUMNS)
        .executeTakeFirst();
      // Mail taken in before may have been placed as if it were somebody else's.
      if (made) await unplaceOwn(trx, ownerId, made.address);
      return made;
    });
  const added = await insert(kind).catch((error: { constraint?: string }) => {
    // Another address became the primary one a moment ago.
    if (error.constraint === 'addresses_one_primary') return insert('alias');
    throw error;
  });
  return added ? { status: 'added' as const, address: added } : { status: 'exists' as const };
}

export type AddressChange = {
  display_name?: string;
  signature?: string;
  enabled?: boolean;
};

export function updateAddress(db: Db, ownerId: string, address: string, change: AddressChange) {
  return db
    .updateTable('addresses')
    .set(change)
    .where('owner_id', '=', ownerId)
    .where('address', '=', addressKey(address))
    .returning(COLUMNS)
    .executeTakeFirst();
}

export async function removeAddress(db: Db, ownerId: string, address: string): Promise<boolean> {
  const { numDeletedRows } = await db
    .deleteFrom('addresses')
    .where('owner_id', '=', ownerId)
    .where('address', '=', addressKey(address))
    .executeTakeFirst();
  return numDeletedRows > 0;
}
