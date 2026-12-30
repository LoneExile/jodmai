import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // What the spam filter said of a mail when it arrived, and its words, hashed, to learn from.
  await sql`alter table messages add column spam jsonb, add column spam_words bytea`.execute(db);
  // What one mail taught, so that nothing is counted twice and an undo can take it back. It
  // outlives its mail: what was learned from a deleted mail stays learned.
  await sql`create table spam_lessons (
    message_id uuid primary key,
    owner_id uuid not null references users on delete cascade,
    kind text not null check (kind in ('spam', 'good')),
    by_owner boolean not null,
    words bytea not null,
    prior jsonb
  )`.execute(db);
  await sql`create index spam_lessons_owner on spam_lessons (owner_id, kind)`.execute(db);
  await sql`create table spam_words (
    owner_id uuid not null references users on delete cascade,
    word bytea not null,
    spam integer not null default 0,
    good integer not null default 0,
    primary key (owner_id, word)
  )`.execute(db);
}
