// Mail set up from the app, one domain so far: what was made at the provider, and the two keys
// the app keeps, sealed with APP_KEY.
import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table mail_setup (
      id boolean primary key default true check (id),
      domain text not null,
      address text not null,
      account_id text,
      bucket text,
      made jsonb not null default '[]',
      keys bytea,
      test_subject text,
      test_at timestamptz
    )
  `.execute(db);
}
