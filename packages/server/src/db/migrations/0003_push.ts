import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // The server's own key for Web Push, made once; the private half sealed with the app key.
  await sql`
    create table push_keys (
      id boolean primary key default true check (id),
      public_key text not null,
      private_key bytea not null
    )`.execute(db);
  await sql`
    create table push_subscriptions (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      -- The sign-in it was made in, whose end ends it; null once that sign-in only ran out.
      session_hash text references sessions on delete cascade,
      endpoint text not null unique,
      p256dh text not null,
      auth text not null,
      preview text not null default 'full' check (preview in ('full', 'minimal')),
      show_codes boolean not null default false
    )`.execute(db);
  await sql`create index push_subscriptions_owner on push_subscriptions (owner_id)`.execute(db);
  // What the phone is to be told, queued with the message it is about.
  await sql`
    create table notifications (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      message_id uuid not null references messages on delete cascade,
      kind text not null check (kind in ('mail', 'send_problem')),
      mark text check (mark in ('new', 'unverified')),
      sign_in boolean not null default false,
      queued_at timestamptz not null,
      attempts integer not null default 0,
      next_at timestamptz not null,
      -- Subscriptions that have it: a retry passes them over.
      served uuid[] not null default '{}',
      sent_at timestamptz,
      unique (message_id, kind)
    )`.execute(db);
  await sql`create index notifications_due on notifications (next_at) where sent_at is null`.execute(
    db,
  );
}
