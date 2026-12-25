import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table drafts (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      -- Grows with every change: what is sent is what was last seen.
      version integer not null default 1,
      mode text not null default 'new' check (mode in ('new', 'all', 'sender', 'forward')),
      -- What it answers or sends on; the draft outlives it.
      reply_to uuid references messages on delete set null,
      from_address text not null,
      to_list jsonb not null default '[]',
      cc_list jsonb not null default '[]',
      bcc_list jsonb not null default '[]',
      subject text not null default '',
      body_text text not null default '',
      body_html text,
      -- A forwarded mail, sent under his words as it was.
      quoted_text text,
      quoted_html text,
      in_reply_to text,
      refs text[] not null default '{}',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db);
  await sql`create index drafts_owner on drafts (owner_id, updated_at desc)`.execute(db);
  await sql`
    create table draft_files (
      id uuid primary key default gen_random_uuid(),
      draft_id uuid not null references drafts on delete cascade,
      owner_id uuid not null references users on delete cascade,
      blob text not null references blobs,
      filename text not null,
      content_type text not null,
      size integer not null,
      content_id text,
      created_at timestamptz not null default now()
    )`.execute(db);
  await sql`create index draft_files_draft on draft_files (draft_id)`.execute(db);
  await sql`create index draft_files_blob on draft_files (blob)`.execute(db);
  await sql`
    create table outbox (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      -- No foreign key: a second press of Send finds what was done after the draft is gone.
      draft_id uuid not null,
      -- The draft as it was when Send was pressed: a window that has seen less is told so.
      draft_version integer not null,
      message_id uuid references messages on delete set null,
      -- The message as built, with its Bcc header.
      blob text not null references blobs,
      from_address text not null,
      state text not null default 'queued'
        check (state in ('queued', 'sending', 'sent', 'failed', 'unknown', 'cancelled')),
      send_after timestamptz not null,
      next_at timestamptz not null,
      attempts integer not null default 0,
      first_tried_at timestamptz,
      claimed_at timestamptz,
      sent_at timestamptz,
      code text,
      reason text,
      provider_message_id text,
      replaced_by uuid references outbox on delete set null,
      created_at timestamptz not null default now()
    )`.execute(db);
  // One send of a draft at a time, whatever the program thinks.
  await sql`
    create unique index outbox_live on outbox (draft_id)
      where state in ('queued', 'sending', 'sent', 'unknown')`.execute(db);
  await sql`create index outbox_due on outbox (next_at) where state = 'queued'`.execute(db);
  await sql`create index outbox_message on outbox (message_id)`.execute(db);
  await sql`create index outbox_blob on outbox (blob)`.execute(db);
  await sql`create index outbox_claimed on outbox (claimed_at)`.execute(db);
  await sql`
    create table outbox_recipients (
      outbox_id uuid not null references outbox on delete cascade,
      address text not null,
      state text not null default 'pending' check (state in
        ('pending', 'queued', 'delivered', 'deferred', 'bounced', 'suppressed', 'failed', 'complained')),
      detail text,
      primary key (outbox_id, address)
    )`.execute(db);
  await sql`
    create table provider_events (
      id text primary key,
      outbox_id uuid references outbox on delete cascade,
      received_at timestamptz not null default now()
    )`.execute(db);
}
