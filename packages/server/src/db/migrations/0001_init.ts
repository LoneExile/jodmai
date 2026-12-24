import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table users (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      role text not null check (role in ('owner', 'member')),
      created_at timestamptz not null default now()
    );
    -- Two people claiming a new server at the same moment: one of them loses.
    create unique index users_one_owner on users (role) where role = 'owner';

    create table settings (
      owner_id uuid primary key references users on delete cascade,
      data jsonb not null default '{}'
    );

    create table people (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      name text not null default '',
      name_locked boolean not null default false,
      known boolean not null default false,
      accepted boolean not null default false,
      category_override text check (category_override in ('person', 'update')),
      blocked boolean not null default false,
      notify text check (notify in ('always', 'never')),
      images_allowed boolean not null default false
    );
    create index people_owner on people (owner_id);

    create table person_addresses (
      owner_id uuid not null references users on delete cascade,
      address_key text not null,
      address text not null,
      person_id uuid not null references people on delete cascade,
      manual boolean not null default false,
      primary key (owner_id, address_key)
    );
    create index person_addresses_person on person_addresses (person_id);

    create table passkeys (
      id text primary key,
      user_id uuid not null references users on delete cascade,
      public_key bytea not null,
      counter bigint not null,
      transports text[] not null default '{}',
      name text not null,
      created_at timestamptz not null default now(),
      last_used_at timestamptz
    );
    create index passkeys_user on passkeys (user_id);

    create table sessions (
      token_hash text primary key,
      user_id uuid not null references users on delete cascade,
      -- The passkey that signed in; removing it ends what it started.
      passkey_id text references passkeys on delete cascade,
      created_at timestamptz not null default now(),
      last_seen_at timestamptz not null default now(),
      expires_at timestamptz not null,
      user_agent text not null default ''
    );
    create index sessions_user on sessions (user_id);

    -- Attempts that count against a limit, kept here so that requests arriving together
    -- cannot each see room for one more.
    create table auth_attempts (
      id bigserial primary key,
      key text not null,
      at timestamptz not null
    );
    create index auth_attempts_key on auth_attempts (key, at);

    -- Sign-in challenges already answered: each is good for one answer.
    create table spent_challenges (
      hash text primary key,
      expires_at timestamptz not null
    );

    -- One-time links made on the server for an owner who lost their passkey.
    create table sign_in_links (
      token_hash text primary key,
      user_id uuid not null references users on delete cascade,
      expires_at timestamptz not null
    );

    -- address holds the comparison key of the address, so one mailbox has one row.
    create table addresses (
      address text primary key,
      owner_id uuid not null references users on delete cascade,
      kind text not null check (kind in ('primary', 'alias', 'external')),
      can_send boolean not null default false,
      enabled boolean not null default true,
      display_name text not null default '',
      signature text not null default ''
    );
    create index addresses_owner on addresses (owner_id);
    create unique index addresses_one_primary on addresses (owner_id) where kind = 'primary';

    create table blobs (
      sha256 text primary key,
      size bigint not null,
      created_at timestamptz not null default now(),
      unused_since timestamptz
    );

    create table threads (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      subject_norm text not null,
      participant_key text not null,
      -- Who takes part, as far as the thread's mails say.
      members text[] not null default '{}',
      last_at timestamptz not null
    );
    create index threads_recent on threads (owner_id, last_at desc, id);
    create index threads_subject on threads (owner_id, subject_norm, last_at);

    create table messages (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      thread_id uuid not null references threads,
      -- The mail it hangs under; a thread is such a tree.
      parent_id uuid references messages on delete set null,
      -- Of the owner's own reply: the mail it was written as an answer to.
      answers_id uuid references messages on delete set null,
      blob text not null references blobs,
      direction text not null check (direction in ('in', 'out')),
      fingerprint text not null,
      wire_id text,
      message_id text,
      in_reply_to text[] not null default '{}',
      refs text[] not null default '{}',
      from_addr text,
      -- The sender's address as addresses are compared.
      from_key text,
      from_name text,
      -- The sender's address is one of the owner's.
      mine boolean not null default false,
      subject text not null,
      sent_at timestamptz,
      -- What the Date header said, when it cannot be the time the message was written.
      date_text text,
      received_at timestamptz not null,
      body_text text not null,
      preview text not null,
      quote_start integer,
      signature_start integer,
      has_html boolean not null,
      has_layout boolean not null,
      -- The HTML part as it is shown; null without one, or when it is too much to lay out.
      html text,
      too_complex boolean not null default false,
      list_id text,
      list_post text,
      list_unsubscribe boolean not null,
      precedence text,
      auto_submitted text,
      spf text not null check (spf in ('pass', 'fail', 'none', 'unknown')),
      dkim text not null check (dkim in ('pass', 'fail', 'none', 'unknown')),
      dmarc text not null check (dmarc in ('pass', 'fail', 'none', 'unknown')),
      spf_domain text,
      dkim_domains text[] not null default '{}',
      seen boolean not null default false,
      starred boolean not null default false,
      imported boolean not null default false,
      -- It passed the sender check, or is imported and exempt.
      verified boolean not null,
      -- Its sender takes no part in the thread it is in.
      newcomer boolean not null default false,
      -- A list, bulk or automatic mail: nobody typed it to the owner.
      automated boolean not null default false,
      -- Its words could not be read: it shows what its headers say, and is there to download.
      unreadable boolean not null default false,
      -- A reply without headers may join it: when it came, no stranger had started its thread.
      open boolean not null default false,
      -- The subject without reply and forward marks.
      topic text not null,
      -- How far what is derived from the raw mail has come, and the version of the code
      -- that made it (0: never read whole). Anything but 'done' is tried again.
      derived text not null check (derived in ('done', 'waiting', 'attention')),
      derived_error text,
      failing_since timestamptz,
      index_version integer not null,
      created_seq bigint not null,
      unique (owner_id, fingerprint)
    );
    create index messages_unbuilt on messages (received_at) where derived <> 'done';
    create index messages_arrival on messages (owner_id, received_at desc, id);
    create index messages_thread on messages (thread_id, received_at);
    create index messages_wire_id on messages (owner_id, wire_id, received_at);
    -- Who claims an id, sender by sender.
    create index messages_claims
      on messages (owner_id, message_id, from_key, verified desc, received_at);
    -- Citers that hang nowhere, found without reading through all that do.
    create index messages_loose_refs on messages using gin (refs) where parent_id is null;
    create index messages_loose_replies on messages using gin (in_reply_to)
      where parent_id is null;
    create index messages_topic on messages (owner_id, topic, from_key, received_at);
    create index messages_open_topic on messages (owner_id, topic, received_at) where open;
    create index messages_parent on messages (parent_id) where parent_id is not null;
    create index messages_answers on messages (answers_id) where answers_id is not null;
    create index messages_unread on messages (owner_id, thread_id) where not seen;
    create index messages_starred on messages (owner_id, thread_id) where starred;

    -- The ids each message cites, to find who cites one.
    create table message_citations (
      message_id uuid not null references messages on delete cascade,
      cited_id text not null,
      owner_id uuid not null references users on delete cascade,
      -- The citer's sender, '' for a message with none.
      from_key text not null,
      received_at timestamptz not null,
      primary key (message_id, cited_id)
    );
    create index message_citations_cited
      on message_citations (owner_id, cited_id, from_key, received_at);

    -- One import: the same files again are the same import, and finish it.
    create table imports (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      -- The files it reads, by their content and folder.
      identity text not null,
      started_at timestamptz not null default now(),
      finished_at timestamptz
    );
    create unique index imports_identity on imports (owner_id, identity);

    create table deliveries (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      source_key text not null,
      blob text not null references blobs,
      envelope_from text,
      envelope_to text,
      received_at timestamptz not null,
      spf text not null check (spf in ('pass', 'fail', 'none', 'unknown')),
      dkim text not null check (dkim in ('pass', 'fail', 'none', 'unknown')),
      dmarc text not null check (dmarc in ('pass', 'fail', 'none', 'unknown')),
      spam text check (spam in ('pass', 'fail', 'none', 'unknown')),
      -- Null for mail that arrived; for imported mail, the folder it was found in.
      folder text,
      from_sent boolean not null default false,
      -- Where it came from: null when it was received.
      import_id uuid references imports on delete set null,
      -- Which message this is a copy of, and whether this delivery was the first of them.
      mail_key text not null,
      claims boolean not null,
      -- What the message is to be like: read or not, and the label it gets.
      seen boolean not null,
      label_system text check (label_system in ('inbox', 'junk', 'trash')),
      label_name text,
      -- Of the delivery that claims the message: where it was last put (its system labels),
      -- so that a resumed import can tell whether the owner has moved it since.
      left_as text,
      failing_since timestamptz,
      -- 'indexed': what it intends is done to its message. 'attention': doing it failed.
      state text not null default 'pending' check (state in ('pending', 'indexed', 'attention')),
      error text,
      message_ref uuid references messages on delete set null
    );
    create unique index deliveries_source on deliveries (owner_id, source_key);
    -- One delivery alone claims each message.
    create unique index deliveries_claim on deliveries (owner_id, mail_key) where claims;
    create index deliveries_pending on deliveries (received_at) where state = 'pending';
    create index deliveries_attention on deliveries (received_at) where state = 'attention';
    create index deliveries_message on deliveries (message_ref);
    create index deliveries_copies on deliveries (owner_id, mail_key);

    create table message_participants (
      message_id uuid not null references messages on delete cascade,
      owner_id uuid not null references users on delete cascade,
      role text not null check (role in ('from', 'to', 'cc', 'bcc', 'reply-to')),
      position integer not null,
      address text not null,
      address_key text not null,
      name text,
      primary key (message_id, role, position)
    );
    create index message_participants_address on message_participants (owner_id, address_key);

    create table labels (
      id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references users on delete cascade,
      name text not null,
      color text,
      system text check (system in ('inbox', 'junk', 'trash'))
    );
    create unique index labels_name on labels (owner_id, name) where system is null;
    create unique index labels_system on labels (owner_id, system) where system is not null;

    create table message_labels (
      message_id uuid not null references messages on delete cascade,
      label_id uuid not null references labels on delete cascade,
      owner_id uuid not null references users on delete cascade,
      primary key (message_id, label_id)
    );
    create index message_labels_label on message_labels (label_id, message_id);

    create table attachments (
      id uuid primary key default gen_random_uuid(),
      message_id uuid not null references messages on delete cascade,
      owner_id uuid not null references users on delete cascade,
      part_id text not null,
      filename text not null,
      content_type text not null,
      size bigint not null,
      content_id text,
      placed boolean not null,
      inline boolean not null
    );
    create index attachments_message on attachments (message_id);

    create table changes (
      seq bigserial primary key,
      owner_id uuid not null references users on delete cascade,
      kind text not null,
      ref uuid not null,
      at timestamptz not null default now()
    );
    create index changes_owner on changes (owner_id, seq);
  `.execute(db);
}
