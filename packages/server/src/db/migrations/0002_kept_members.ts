import { type Kysely, sql } from 'kysely';

/**
 * Who took part in a conversation whose mail has since been removed for good; null while
 * none of it has. Without it, whoever is left at the top would pass for its starter.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table threads add column kept text[]`.execute(db);
}
