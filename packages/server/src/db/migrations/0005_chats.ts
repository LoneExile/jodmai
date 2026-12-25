import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Derived from the messages: emptied and filled again at will. Which tab a conversation
  // is in and what is unread in it are worked out when it is read.
  await sql`
    create table chats (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      -- Who it is between, so that what he chose for it survives being made anew.
      key text not null,
      kind text not null check (
        kind in ('direct', 'group', 'list', 'update', 'self', 'blind', 'unverified', 'newcomer')
      ),
      -- When its latest mail came.
      last_at timestamptz not null,
      unique (owner_id, key)
    )`.execute(db);
  await sql`create index chats_recent on chats (owner_id, last_at desc, id)`.execute(db);
  await sql`
    create table chat_members (
      chat_id uuid not null references chats on delete cascade,
      person_id uuid not null references people on delete cascade,
      owner_id uuid not null references users on delete cascade,
      primary key (chat_id, person_id)
    )`.execute(db);
  await sql`create index chat_members_person on chat_members (person_id)`.execute(db);
  // What he chose, by the conversation's key: never rebuilt.
  await sql`
    create table chat_prefs (
      owner_id uuid not null references users on delete cascade,
      key text not null,
      notify text check (notify in ('always', 'never')),
      category text check (category in ('person', 'update')),
      -- Archived up to this change: listed again once something newer is in it.
      archived_up_to bigint,
      primary key (owner_id, key)
    )`.execute(db);
  await sql`
    alter table messages
      add column chat_id uuid references chats on delete set null,
      add column blind_copied boolean not null default false`.execute(db);
  await sql`create index messages_chat on messages (chat_id, received_at desc, id)`.execute(db);
  // Looked through when somebody becomes known: what claimed to be them may stand with theirs.
  await sql`create index messages_unverified on messages (owner_id, from_key) where not verified`.execute(
    db,
  );
  await sql`create index messages_unchatted on messages (owner_id) where chat_id is null`.execute(
    db,
  );
}
