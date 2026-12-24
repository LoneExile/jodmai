import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/db/client.ts';
import { migrate, NewerDatabaseError } from '../../src/db/migrate.ts';
import { testDatabase } from '../database.ts';

const databases: { drop(): Promise<void> }[] = [];
const open: Db[] = [];

async function fresh(): Promise<{ db: Db; url: string }> {
  const database = await testDatabase();
  databases.push(database);
  const db = createDb(database.url);
  open.push(db);
  return { db, url: database.url };
}

const tables = async (db: Db) => (await db.introspection.getTables()).map((t) => t.name).sort();

afterAll(async () => {
  await Promise.all(open.map((db) => db.destroy()));
  await Promise.all(databases.map((d) => d.drop()));
});

describe('migrate', () => {
  it('creates the schema once, however often it runs', async () => {
    const { db } = await fresh();
    await migrate(db);
    const first = await tables(db);
    await migrate(db);
    expect(await tables(db)).toEqual(first);
    expect(first).toEqual(
      expect.arrayContaining([
        'addresses',
        'attachments',
        'blobs',
        'changes',
        'deliveries',
        'labels',
        'message_labels',
        'message_participants',
        'messages',
        'passkeys',
        'people',
        'person_addresses',
        'sessions',
        'settings',
        'threads',
        'users',
      ]),
    );
    const applied = await sql<{ name: string }>`select name from schema_migrations`.execute(db);
    expect(applied.rows).toEqual([{ name: '0001_init' }]);
  });

  it('lets two processes migrate at the same moment', async () => {
    const { db, url } = await fresh();
    const other = createDb(url);
    open.push(other);
    await Promise.all([migrate(db), migrate(other)]);
    expect(await tables(db)).toContain('messages');
  });

  it('refuses a database that a newer version has migrated', async () => {
    const { db } = await fresh();
    await migrate(db);
    await sql`insert into schema_migrations (name) values ('9999_later')`.execute(db);
    await expect(migrate(db)).rejects.toBeInstanceOf(NewerDatabaseError);
    await expect(migrate(db)).rejects.toThrow(/9999_later/);
  });
});

describe('the schema', () => {
  let db: Db;
  let owner: string;
  let thread: string;

  beforeAll(async () => {
    ({ db } = await fresh());
    await migrate(db);
    owner = (
      await db
        .insertInto('users')
        .values({ name: 'Ann', role: 'owner' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    thread = (
      await db
        .insertInto('threads')
        .values({ owner_id: owner, subject_norm: 'x', participant_key: 'k', last_at: new Date() })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('blobs').values({ sha256: 'aa', size: 1 }).execute();
  });

  const delivery = (source_key: string) => ({
    owner_id: owner,
    source_key,
    blob: 'aa',
    received_at: new Date(),
    spf: 'unknown' as const,
    dkim: 'unknown' as const,
    dmarc: 'unknown' as const,
    mail_key: source_key,
    claims: true,
    seen: false,
  });

  const message = (fingerprint: string) => ({
    owner_id: owner,
    thread_id: thread,
    blob: 'aa',
    direction: 'in' as const,
    fingerprint,
    subject: 's',
    received_at: new Date(),
    body_text: '',
    preview: '',
    has_html: false,
    has_layout: false,
    list_unsubscribe: false,
    spf: 'unknown' as const,
    dkim: 'unknown' as const,
    dmarc: 'unknown' as const,
    verified: false,
    topic: '',
    derived: 'done' as const,
    index_version: 1,
    created_seq: 1,
  });

  it('keeps one delivery per source key', async () => {
    await db.insertInto('deliveries').values(delivery('inbound/1')).execute();
    await expect(
      db.insertInto('deliveries').values(delivery('inbound/1')).execute(),
    ).rejects.toThrow(/unique/);
  });

  it('lets one delivery alone claim a message', async () => {
    const copy = (key: string, claims: boolean) => ({ ...delivery(key), mail_key: 'm', claims });
    await db.insertInto('deliveries').values(copy('claim/1', true)).execute();
    await db.insertInto('deliveries').values(copy('claim/2', false)).execute();
    await expect(
      db.insertInto('deliveries').values(copy('claim/3', true)).execute(),
    ).rejects.toThrow(/unique/);
  });

  it('keeps one message per owner and fingerprint', async () => {
    await db.insertInto('messages').values(message('f')).execute();
    await expect(db.insertInto('messages').values(message('f')).execute()).rejects.toThrow(
      /unique/,
    );
    const other = await db
      .insertInto('users')
      .values({ name: 'Bo', role: 'member' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('messages')
      .values({ ...message('f'), owner_id: other.id })
      .execute();
  });

  it('gives bigint columns back as numbers', async () => {
    const row = await db.selectFrom('blobs').select('size').executeTakeFirstOrThrow();
    expect(row.size).toBe(1);
    const change = await db
      .insertInto('changes')
      .values({ owner_id: owner, kind: 'message', ref: thread })
      .returning('seq')
      .executeTakeFirstOrThrow();
    expect(typeof change.seq).toBe('number');
  });
});
