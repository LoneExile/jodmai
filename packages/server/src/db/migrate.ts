import { type Kysely, sql } from 'kysely';
import type { Db } from './client.ts';
import * as init from './migrations/0001_init.ts';
import * as removedMail from './migrations/0002_removed_mail.ts';
import * as push from './migrations/0003_push.ts';
import * as send from './migrations/0004_send.ts';
import * as chats from './migrations/0005_chats.ts';
import * as blocked from './migrations/0006_blocked.ts';
import * as search from './migrations/0007_search.ts';
import * as leaving from './migrations/0008_leaving.ts';
import * as restore from './migrations/0009_restore.ts';
import * as devices from './migrations/0010_devices.ts';
import * as mailSetup from './migrations/0011_mail_setup.ts';
import * as oidc from './migrations/0012_oidc.ts';
import * as spam from './migrations/0013_spam.ts';

/** Forward only, in this order. A released migration is never edited. */
const MIGRATIONS: { name: string; up: (db: Kysely<unknown>) => Promise<void> }[] = [
  { name: '0001_init', up: init.up },
  { name: '0002_removed_mail', up: removedMail.up },
  { name: '0003_push', up: push.up },
  { name: '0004_send', up: send.up },
  { name: '0005_chats', up: chats.up },
  { name: '0006_blocked', up: blocked.up },
  { name: '0007_search', up: search.up },
  { name: '0008_leaving', up: leaving.up },
  { name: '0009_restore', up: restore.up },
  { name: '0010_devices', up: devices.up },
  { name: '0011_mail_setup', up: mailSetup.up },
  { name: '0012_oidc', up: oidc.up },
  { name: '0013_spam', up: spam.up },
];

export class NewerDatabaseError extends Error {
  override name = 'NewerDatabaseError';
}

/** Any number no other user of this database takes. */
const LOCK = 0x6a6f646d;

/** Brings the schema up to date in one transaction, one process at a time. */
export async function migrate(db: Db): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(${LOCK})`.execute(trx);
    await sql`
      create table if not exists schema_migrations (
        name text primary key,
        applied_at timestamptz not null default now()
      )`.execute(trx);
    const { rows } = await sql<{ name: string }>`select name from schema_migrations`.execute(trx);
    const applied = new Set(rows.map((row) => row.name));
    const unknown = [...applied].filter((name) => !MIGRATIONS.some((m) => m.name === name));
    if (unknown.length > 0) {
      throw new NewerDatabaseError(
        `the database was migrated by a newer version (${unknown.sort().join(', ')}); ` +
          'run that version, or restore a backup made before it',
      );
    }
    for (const { name, up } of MIGRATIONS) {
      if (applied.has(name)) continue;
      await up(trx as unknown as Kysely<unknown>);
      await sql`insert into schema_migrations (name) values (${name})`.execute(trx);
    }
  });
}
