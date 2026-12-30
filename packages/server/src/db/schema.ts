/** The tables of the migrations, as Kysely sees them. */

import type { ChatKind } from '@jodmai/core/chat';
import type { OutboxState } from '@jodmai/core/outbox-state';
import type { ReplyMode } from '@jodmai/core/reply';
import type { Addr, Verdict } from '@jodmai/core/types';
import type { Made } from '@jodmai/providers/cloudflare/setup';
import type { RecipientState } from '@jodmai/providers/types';
import type { ColumnType, Generated, JSONColumnType } from 'kysely';
import type { Restored } from '../ingest/state.ts';
import type { Prior, SpamState } from '../mail/spam.ts';

/** Read as a Date; set by the database unless given. */
type Created = ColumnType<Date, Date | undefined, Date>;

export type Role = 'owner' | 'member';
export type AddressKind = 'primary' | 'alias' | 'external';
export type SystemLabel = 'inbox' | 'junk' | 'trash';
export type ParticipantRole = 'from' | 'to' | 'cc' | 'bcc' | 'reply-to';
/** How far what is derived from a message's raw mail has come. */
export type Derived = 'done' | 'waiting' | 'attention';

export interface DB {
  users: {
    id: Generated<string>;
    name: string;
    role: Role;
    created_at: Created;
    /** A single sign-on counts only if the provider asked who he is after this. */
    sso_after: Generated<Date | null>;
  };
  settings: { owner_id: string; data: JSONColumnType<Record<string, unknown>> };
  chats: {
    id: Generated<string>;
    owner_id: string;
    key: string;
    kind: ChatKind;
    last_at: Date;
  };
  chat_members: { chat_id: string; person_id: string; owner_id: string };
  chat_prefs: {
    owner_id: string;
    key: string;
    notify: 'always' | 'never' | null;
    category: 'person' | 'update' | null;
    archived_up_to: number | null;
  };
  people: {
    id: Generated<string>;
    owner_id: string;
    name: Generated<string>;
    name_locked: Generated<boolean>;
    known: Generated<boolean>;
    accepted: Generated<boolean>;
    category_override: 'person' | 'update' | null;
    blocked: Generated<boolean>;
    notify: 'always' | 'never' | null;
    images_allowed: Generated<boolean>;
  };
  person_addresses: {
    owner_id: string;
    address_key: string;
    address: string;
    person_id: string;
    manual: Generated<boolean>;
  };
  passkeys: {
    id: string;
    user_id: string;
    public_key: Buffer;
    counter: number;
    transports: Generated<string[]>;
    name: string;
    created_at: Created;
    last_used_at: Date | null;
  };
  auth_attempts: { id: Generated<number>; key: string; at: Date };
  spent_challenges: { hash: string; expires_at: Date };
  sessions: {
    token_hash: string;
    user_id: string;
    passkey_id: string | null;
    created_at: Created;
    last_seen_at: Created;
    expires_at: Date;
    user_agent: Generated<string>;
    /** How the device is named to the pages: never the token or its hash. */
    id: Generated<string>;
    /** When it was signed out from elsewhere. */
    ended_at: Generated<Date | null>;
    /** When it then said that it holds none of the mail any more. */
    removed_at: Generated<Date | null>;
    /** Whether it keeps mail to be read with no network, as it last said. */
    keeps: Generated<boolean | null>;
    /** Signed in through single sign-on, not with a passkey. */
    via_oidc: Generated<boolean>;
    oidc_identity_id: Generated<string | null>;
  };
  oidc_identities: {
    id: Generated<string>;
    user_id: string;
    issuer: string;
    subject: string;
    /** What the provider calls the account, to show: it decides nothing. */
    label: string;
    created_at: Date;
    last_used_at: Date | null;
  };
  sign_in_links: { token_hash: string; user_id: string; expires_at: Date };
  addresses: {
    address: string;
    owner_id: string;
    kind: AddressKind;
    can_send: Generated<boolean>;
    enabled: Generated<boolean>;
    display_name: Generated<string>;
    signature: Generated<string>;
  };
  blobs: { sha256: string; size: number; created_at: Created; unused_since: Date | null };
  threads: {
    id: Generated<string>;
    owner_id: string;
    subject_norm: string;
    participant_key: string;
    members: Generated<string[]>;
    last_at: Date;
    kept: Generated<string[] | null>;
  };
  messages: {
    id: Generated<string>;
    owner_id: string;
    thread_id: string;
    parent_id: Generated<string | null>;
    answers_id: Generated<string | null>;
    /** On a mail of his that asks a list to be left: the list's address. */
    leaving: Generated<string | null>;
    blob: string;
    direction: 'in' | 'out';
    fingerprint: string;
    wire_id: string | null;
    message_id: string | null;
    in_reply_to: Generated<string[]>;
    refs: Generated<string[]>;
    from_addr: string | null;
    from_key: string | null;
    from_name: string | null;
    mine: Generated<boolean>;
    subject: string;
    sent_at: Date | null;
    date_text: string | null;
    received_at: Date;
    body_text: string;
    /** Everything of it that is searched; see `searchDoc`. */
    search: Generated<string>;
    preview: string;
    quote_start: number | null;
    signature_start: number | null;
    has_html: boolean;
    has_layout: boolean;
    html: Generated<string | null>;
    too_complex: Generated<boolean>;
    list_id: string | null;
    list_post: string | null;
    list_unsubscribe: boolean;
    precedence: string | null;
    auto_submitted: string | null;
    spf: Verdict;
    dkim: Verdict;
    dmarc: Verdict;
    spf_domain: string | null;
    dkim_domains: Generated<string[]>;
    seen: Generated<boolean>;
    starred: Generated<boolean>;
    imported: Generated<boolean>;
    verified: boolean;
    /** It was shown as a trick where it was exported from, and stays so. */
    suspect: Generated<boolean>;
    newcomer: Generated<boolean>;
    chat_id: string | null;
    blind_copied: Generated<boolean>;
    automated: Generated<boolean>;
    unreadable: Generated<boolean>;
    derived: Derived;
    derived_error: Generated<string | null>;
    failing_since: Generated<Date | null>;
    open: Generated<boolean>;
    topic: string;
    index_version: number;
    created_seq: number;
    severed: Generated<boolean>;
    /** What the spam filter said when it arrived; null where it did not look. */
    spam: ColumnType<SpamState | null, string | undefined, string | null>;
    /** Its words, hashed, eight bytes each, for what the owner may teach with it. */
    spam_words: ColumnType<Buffer | null, Buffer | undefined, Buffer | null>;
  };
  spam_lessons: {
    message_id: string;
    owner_id: string;
    kind: 'spam' | 'good';
    /** He said so himself; else it was taken from what he sent and kept. */
    by_owner: boolean;
    words: Buffer;
    prior: ColumnType<Prior | null, string | null | undefined, string | null>;
  };
  spam_words: {
    owner_id: string;
    word: Buffer;
    spam: Generated<number>;
    good: Generated<number>;
  };
  mail_setup: {
    id: Generated<boolean>;
    domain: string;
    address: string;
    account_id: string | null;
    bucket: string | null;
    made: JSONColumnType<Made[], string | undefined, string>;
    keys: Buffer | null;
    test_subject: string | null;
    test_at: Date | null;
  };
  push_keys: {
    id: Generated<boolean>;
    public_key: string;
    private_key: Buffer;
  };
  push_subscriptions: {
    id: Generated<string>;
    owner_id: string;
    session_hash: string | null;
    endpoint: string;
    p256dh: string;
    auth: string;
    preview: Generated<'full' | 'minimal'>;
    show_codes: Generated<boolean>;
  };
  notifications: {
    id: Generated<string>;
    owner_id: string;
    message_id: string;
    kind: 'mail' | 'send_problem';
    mark: 'new' | 'unverified' | null;
    sign_in: Generated<boolean>;
    queued_at: Date;
    attempts: Generated<number>;
    next_at: Date;
    served: Generated<string[]>;
    sent_at: Date | null;
  };
  drafts: {
    id: Generated<string>;
    owner_id: string;
    version: Generated<number>;
    mode: Generated<'new' | ReplyMode>;
    reply_to: string | null;
    from_address: string;
    to_list: ColumnType<Addr[], string | undefined, string>;
    cc_list: ColumnType<Addr[], string | undefined, string>;
    bcc_list: ColumnType<Addr[], string | undefined, string>;
    subject: Generated<string>;
    body_text: Generated<string>;
    body_html: string | null;
    quoted_text: Generated<string | null>;
    quoted_html: Generated<string | null>;
    in_reply_to: string | null;
    refs: Generated<string[]>;
    /** The list's address this mail asks to leave, matched as addresses are. */
    leaving: Generated<string | null>;
    created_at: Created;
    updated_at: Created;
  };
  draft_files: {
    id: Generated<string>;
    draft_id: string;
    owner_id: string;
    blob: string;
    filename: string;
    content_type: string;
    size: number;
    content_id: string | null;
    created_at: Created;
  };
  outbox: {
    id: Generated<string>;
    owner_id: string;
    draft_id: string;
    draft_version: number;
    message_id: string | null;
    blob: string;
    from_address: string;
    state: Generated<OutboxState>;
    send_after: Date;
    next_at: Date;
    attempts: Generated<number>;
    first_tried_at: Date | null;
    claimed_at: Date | null;
    sent_at: Date | null;
    code: string | null;
    reason: string | null;
    provider_message_id: string | null;
    replaced_by: string | null;
    created_at: Created;
  };
  outbox_recipients: {
    outbox_id: string;
    address: string;
    state: Generated<'pending' | 'failed' | RecipientState['state'] | 'deferred' | 'complained'>;
    detail: string | null;
  };
  provider_events: { id: string; outbox_id: string | null; received_at: Created };
  removed_ids: {
    owner_id: string;
    message_id: string;
    from_key: string;
    removed_seq: number;
  };
  message_citations: {
    message_id: string;
    cited_id: string;
    owner_id: string;
    from_key: string;
    received_at: Date;
  };
  deliveries: {
    id: Generated<string>;
    owner_id: string;
    source_key: string;
    blob: string;
    envelope_from: string | null;
    envelope_to: string | null;
    received_at: Date;
    spf: Verdict;
    dkim: Verdict;
    dmarc: Verdict;
    spam: Verdict | null;
    folder: Generated<string | null>;
    from_sent: Generated<boolean>;
    import_id: Generated<string | null>;
    mail_key: string;
    claims: boolean;
    seen: boolean;
    label_system: SystemLabel | null;
    label_name: string | null;
    left_as: Generated<string | null>;
    /** For a mail of this app's own export, what was said of it there. */
    restored: ColumnType<Restored | null, string | null | undefined, never>;
    failing_since: Generated<Date | null>;
    state: Generated<'pending' | 'indexed' | 'attention'>;
    error: string | null;
    message_ref: string | null;
  };
  imports: {
    id: Generated<string>;
    owner_id: string;
    identity: string;
    started_at: Generated<Date>;
    finished_at: Date | null;
  };
  message_participants: {
    message_id: string;
    owner_id: string;
    role: ParticipantRole;
    position: number;
    address: string;
    address_key: string;
    name: string | null;
  };
  labels: {
    id: Generated<string>;
    owner_id: string;
    name: string;
    color: string | null;
    system: SystemLabel | null;
  };
  message_labels: {
    message_id: string;
    label_id: string;
    owner_id: string;
    by_block: Generated<boolean>;
  };
  attachments: {
    id: Generated<string>;
    message_id: string;
    owner_id: string;
    part_id: string;
    filename: string;
    content_type: string;
    size: number;
    content_id: string | null;
    placed: boolean;
  };
  changes: {
    seq: Generated<number>;
    owner_id: string;
    kind: string;
    ref: string;
    at: Created;
  };
}
