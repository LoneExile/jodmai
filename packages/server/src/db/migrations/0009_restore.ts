import { type Kysely, sql } from 'kysely';

// What an export of this app says of a mail travels with its delivery; a mail that was shown
// as a trick there is shown so here.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table deliveries add column restored jsonb`.execute(db);
  await sql`alter table messages add column suspect boolean not null default false`.execute(db);
}
