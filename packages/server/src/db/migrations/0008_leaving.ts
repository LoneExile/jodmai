import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // The list's own address a mail asks to leave: the list chose it, so writing to it makes
  // nobody known.
  await sql`alter table drafts add column leaving text`.execute(db);
  await sql`alter table messages add column leaving text`.execute(db);
}
