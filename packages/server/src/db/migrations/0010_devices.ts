import { type Kysely, sql } from 'kysely';

// A sign-in ended from elsewhere is remembered, so that the owner can be told whether its
// device has been reached since and has removed the mail it kept.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table sessions
      add column id uuid not null default gen_random_uuid(),
      add column ended_at timestamptz,
      add column removed_at timestamptz,
      add column keeps boolean
  `.execute(db);
  await sql`create unique index sessions_id on sessions (id)`.execute(db);
}
