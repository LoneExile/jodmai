import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Who may sign in through the provider: only what the owner linked, known by the provider's
  // own name for it. Nothing else about an identity decides anything.
  await sql`create table oidc_identities (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references users on delete cascade,
    issuer text not null,
    subject text not null,
    label text not null,
    created_at timestamptz not null,
    last_used_at timestamptz,
    unique (issuer, subject)
  )`.execute(db);
  // Kept beside the identity's id, which goes when the identity is unlinked: what such a
  // sign-in may not do, it may still not do.
  await sql`alter table sessions
    add column via_oidc boolean not null default false,
    add column oidc_identity_id uuid references oidc_identities on delete set null`.execute(db);
}
