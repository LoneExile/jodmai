/**
 * The rows many messages share: people and labels. Callers hold the owner's indexing lock,
 * so nothing here is made twice.
 */
import { randomUUID } from 'node:crypto';
import { addressKey } from '@jodmai/core/address';
import type { Db } from '../db/client.ts';
import type { Folder } from './sources.ts';

/**
 * Makes a person for each address that has none; nothing is ever merged. A name is taken
 * only where there is none yet.
 *
 * @param known the owner wrote to these
 */
export async function ensurePeople(
  trx: Db,
  ownerId: string,
  addresses: { address: string; name?: string }[],
  known: boolean,
): Promise<void> {
  const wanted = new Map<string, { address: string; name: string }>();
  for (const { address, name = '' } of addresses) {
    const key = addressKey(address);
    const had = wanted.get(key);
    if (!had) wanted.set(key, { address, name });
    else had.name ||= name;
  }
  if (wanted.size === 0) return;
  const existing = await trx
    .selectFrom('person_addresses')
    .select(['address_key', 'person_id'])
    .where('owner_id', '=', ownerId)
    .where('address_key', 'in', [...wanted.keys()])
    .execute();
  const people = new Map(existing.map((row) => [row.address_key, row.person_id]));

  const missing = [...wanted]
    .filter(([key]) => !people.has(key))
    .map(([key, value]) => ({ id: randomUUID(), key, ...value }));
  if (missing.length > 0) {
    await trx
      .insertInto('people')
      .values(missing.map((m) => ({ id: m.id, owner_id: ownerId, name: m.name, known })))
      .execute();
    await trx
      .insertInto('person_addresses')
      .values(
        missing.map((m) => ({
          owner_id: ownerId,
          address_key: m.key,
          address: m.address,
          person_id: m.id,
        })),
      )
      .execute();
  }

  for (const [key, id] of people) {
    const name = wanted.get(key)?.name;
    if (!name) continue;
    await trx
      .updateTable('people')
      .set({ name })
      .where('id', '=', id)
      .where('name', '=', '')
      .where('name_locked', '=', false)
      .execute();
  }
  if (known && people.size > 0) {
    await trx
      .updateTable('people')
      .set({ known: true })
      .where('id', 'in', [...people.values()])
      .execute();
  }
}

/** The id of a system label or of one of the owner's own, made if need be. */
export async function labelId(trx: Db, ownerId: string, label: Folder): Promise<string> {
  const system = 'system' in label ? label.system : null;
  const name = 'system' in label ? label.system : label.name;
  let search = trx.selectFrom('labels').select('id').where('owner_id', '=', ownerId);
  search = system
    ? search.where('system', '=', system)
    : search.where('system', 'is', null).where('name', '=', name);
  const found = await search.executeTakeFirst();
  if (found) return found.id;
  const made = await trx
    .insertInto('labels')
    .values({ owner_id: ownerId, name, color: null, system })
    .returning('id')
    .executeTakeFirstOrThrow();
  return made.id;
}
