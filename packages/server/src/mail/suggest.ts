/**
 * Whom an address being typed may be: only people the owner has written to, said he knows or
 * named, so that no stranger can put himself in the list by writing.
 */
import type { Addr } from '@jodmai/core/types';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { acquaintances, addressee } from './queries.ts';

const MOST = 8;
const MOST_WORDS = 5;
const LONGEST_WORD = 100;

export async function suggestPeople(db: Db, ownerId: string, typed: string): Promise<Addr[]> {
  const words = typed.split(/\s+/).filter(Boolean).slice(0, MOST_WORDS);
  if (words.length === 0) return [];
  const each = words.map((word) => {
    const part = `%${word.slice(0, LONGEST_WORD).replace(/[\\%_]/g, '\\$&')}%`;
    return sql<boolean>`concat_ws(' ', p.name, a.address) ilike ${part}`;
  });
  // Those he has had mail with latest come first.
  const { rows } = await sql<{ name: string; address: string }>`
    select p.name, a.address from people p join person_addresses a on a.person_id = p.id
      where p.owner_id = ${ownerId} and not p.blocked
        and (p.known or p.accepted or p.name_locked)
        and ${sql.join(each, sql` and `)}
      order by (select max(m.received_at) from message_participants mp
          join messages m on m.id = mp.message_id
          where mp.owner_id = p.owner_id and mp.address_key = a.address_key) desc nulls last,
        a.address
      limit ${MOST * 2}
  `.execute(db);
  const owner = await acquaintances(db, ownerId);
  return rows
    .filter((row) => !owner.mine(row.address))
    .slice(0, MOST)
    .map((row) => {
      const { name } = addressee({ name: row.name || null, address: row.address }, owner);
      return { address: row.address, ...(name && { name }) };
    });
}
