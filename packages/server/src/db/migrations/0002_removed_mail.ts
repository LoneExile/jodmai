import { type Kysely, sql } from 'kysely';

/** What has to outlive mail removed for good, so that nobody can step into its place. */
export async function up(db: Kysely<unknown>): Promise<void> {
  // Who took part in a conversation whose mail has been removed; null while none of it has.
  await sql`alter table threads add column kept text[]`.execute(db);
  // What hung under removed mail: it is never hung anywhere else.
  await sql`alter table messages add column severed boolean not null default false`.execute(db);
  // The ids removed mail went by, whose it was ('' without a sender), and after which change.
  await sql`
    create table removed_ids (
      owner_id uuid not null references users on delete cascade,
      message_id text not null,
      from_key text not null,
      removed_seq bigint not null,
      primary key (owner_id, message_id, from_key)
    )`.execute(db);
}
