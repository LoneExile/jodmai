/**
 * In a mailbox of 200,000, taking one more message reads none of it through. The plans
 * are those of the statements the indexer really runs, the foreign key checks included.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { createDb } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import type { DB } from '../../src/db/schema.ts';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { type IndexDeps, indexDelivery } from '../../src/ingest/index-message.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { testDatabase } from '../database.ts';

const MAILS = 200_000;
const me = 'me@example.org';
/** A statement that looks at this many rows of one table is reading it through. */
const MOST = 10_000;

type Node = {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  Plans?: Node[];
};
type Plan = { 'Query Text': string; Plan: Node };

const plans: Plan[] = [];
let deps: IndexDeps;
let owner: string;
let drop: () => Promise<void>;
let directory: string;

/** The indexer's database, with every plan sent back as a notice. */
function watched(url: string): Kysely<DB> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  pool.on('connect', (client) => {
    client.on('notice', (notice) => {
      const text = notice.message ?? '';
      const at = text.indexOf('{');
      if (text.startsWith('duration:') && at >= 0) plans.push(JSON.parse(text.slice(at)));
    });
    void client.query(`
      load 'auto_explain';
      set auto_explain.log_min_duration = 0;
      set auto_explain.log_analyze = on;
      set auto_explain.log_format = 'json';
      set auto_explain.log_nested_statements = on;
      set auto_explain.log_level = 'notice';
    `);
  });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

async function fill(url: string): Promise<void> {
  const db = createDb(url);
  await migrate(db);
  owner = (
    await db
      .insertInto('users')
      .values({ name: 'Owner', role: 'owner' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  await db
    .insertInto('addresses')
    .values({ address: me, owner_id: owner, kind: 'primary' })
    .execute();
  await db.insertInto('blobs').values({ sha256: 'seed', size: 1, unused_since: null }).execute();

  // Threads of four, 2,000 senders, 5,000 subjects; then 5,000 mails citing an id nobody
  // has claimed yet, and 5,000 claiming one id.
  await sql`
    insert into threads (id, owner_id, subject_norm, participant_key, last_at)
    select md5('t' || t)::uuid, ${owner}, 'topic ' || (t % 5000), '',
        timestamptz '2025-01-01' + t * interval '1 minute'
      from generate_series(0, ${sql.lit(MAILS / 4 - 1)}) t
  `.execute(db);
  const columns = sql.raw(`(id, owner_id, thread_id, parent_id, blob, direction, fingerprint,
    message_id, in_reply_to, refs, from_addr, from_key, subject, topic, received_at, body_text,
    preview, has_html, has_layout, list_unsubscribe, spf, dkim, dmarc, verified, open,
    derived, index_version, created_seq)`);
  const rest = sql.raw(`'', '', false, false, false, 'unknown', 'unknown', 'unknown', true`);
  await sql`
    insert into messages ${columns}
    select md5('m' || i)::uuid, ${owner}, md5('t' || (i / 4))::uuid,
        case when i % 4 > 0 then md5('m' || (i - 1))::uuid end, 'seed', 'in', 'seed' || i,
        'm' || i || '@x',
        case when i % 4 > 0 then array['m' || (i - 1) || '@x'] else '{}' end,
        case when i % 4 > 0 then array['m' || (i - 1) || '@x'] else '{}' end,
        'p' || (i % 2000) || '@x.example', 'p' || (i % 2000) || '@x.example',
        'Re: topic ' || ((i / 4) % 5000), 'topic ' || ((i / 4) % 5000),
        timestamptz '2025-01-01' + i * interval '15 seconds', ${rest}, i % 2000 < 100, 'done', 1, i
      from generate_series(0, ${sql.lit(MAILS - 1)}) i
  `.execute(db);
  for (const [name, id, cites] of [
    ['cites', `'c' || i || '@evil'`, `array['unclaimed@x']`],
    ['claims', `'claimed@x'`, `'{}'::text[]`],
  ] as const) {
    await sql`
      insert into threads (id, owner_id, subject_norm, participant_key, last_at)
      select md5(${sql.lit(name)} || i)::uuid, ${owner}, 'spam', '', timestamptz '2025-02-01'
        from generate_series(1, 5000) i
    `.execute(db);
    await sql`
      insert into messages ${columns}
      select md5(${sql.lit(`${name}-`)} || i)::uuid, ${owner}, md5(${sql.lit(name)} || i)::uuid,
          null, 'seed', 'in', ${sql.lit(name)} || i, ${sql.raw(id)}, ${sql.raw(cites)},
          ${sql.raw(cites)}, 'x@evil.test', 'x@evil.test', 'spam', 'spam',
          timestamptz '2025-02-01' + i * interval '1 second', ${rest}, false, 'done', 1, i
        from generate_series(1, 5000) i
    `.execute(db);
  }
  await sql`
    insert into message_participants (message_id, owner_id, role, position, address, address_key)
    select id, owner_id, 'from', 0, from_key, from_key from messages
    union all
    select id, owner_id, 'to', 0, ${me}, ${me} from messages
  `.execute(db);
  await sql`
    insert into message_citations (message_id, cited_id, owner_id, from_key, received_at)
    select id, unnest(refs), owner_id, from_key, received_at from messages
  `.execute(db);
  await sql`
    with known as (
      select gen_random_uuid() as id, 'p' || n || '@x.example' as key
        from generate_series(0, 99) n
    ), made as (
      insert into people (id, owner_id, name, known) select id, ${owner}, '', true from known
    )
    insert into person_addresses (owner_id, address_key, address, person_id)
    select ${owner}, key, key, id from known
  `.execute(db);
  await sql`analyze`.execute(db);
  await db.destroy();
}

beforeAll(async () => {
  const database = await testDatabase();
  drop = database.drop;
  await fill(database.url);
  directory = await mkdtemp(join(tmpdir(), 'scale-'));
  deps = {
    db: watched(database.url),
    blobs: fsBlobStore(directory),
    reader: createMailReader(),
    log: {
      info: () => {},
      error: (message) => {
        throw new Error(message);
      },
    },
    trustedAuthServId: 'mx.example',
  };
}, 900_000);

afterAll(async () => {
  await deps.reader.close();
  await deps.db.destroy();
  await drop();
  await rm(directory, { recursive: true, force: true });
});

const text = (from: string, headers: Record<string, string>) =>
  new TextEncoder().encode(
    `${Object.entries({
      'Authentication-Results': `mx.example; dmarc=pass header.from=${from.split('@')[1]}`,
      From: from,
      To: me,
      ...headers,
    })
      .map(([name, value]) => `${name}: ${value}`)
      .join('\r\n')}\r\n\r\nbody\r\n`,
  );
const cite = (id: string) => ({ 'In-Reply-To': `<${id}>`, References: `<${id}>` });

/** What of a plan reads through a table. */
function scans(node: Node): string[] {
  const looked =
    (node['Actual Rows'] +
      (node['Rows Removed by Filter'] ?? 0) +
      (node['Rows Removed by Index Recheck'] ?? 0)) *
    node['Actual Loops'];
  const through =
    node['Relation Name'] !== undefined &&
    (looked > MOST || (node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'messages'));
  const here = through
    ? [`${node['Node Type']} of ${node['Relation Name']} (${node['Index Name']}): ${looked} rows`]
    : [];
  return [...here, ...(node.Plans ?? []).flatMap(scans)];
}

let keys = 0;
async function take(raw: Uint8Array, receivedAt = new Date('2026-12-01')) {
  const { deliveryId } = await acceptInbound(deps, owner, {
    key: `${++keys}.eml`,
    from: 'bounce@example.com',
    to: me,
    receivedAt,
    raw: async () => raw,
  });
  return deliveryId;
}

describe('one more mail in a mailbox of 200,000', () => {
  it.each<[string, () => Promise<string>]>([
    [
      'a reply',
      () => take(text('p1@x.example', { 'Message-ID': '<new1@x>', ...cite('m100000@x') })),
    ],
    [
      'a reply without headers',
      () => take(text('p1@x.example', { Subject: 'Re: topic 7', 'Message-ID': '<new2@x>' })),
    ],
    [
      'the mail that thousands have cited',
      () => take(text('p2@x.example', { 'Message-ID': '<unclaimed@x>' })),
    ],
    [
      'a reply to an id that thousands claim',
      () => take(text('p3@x.example', { 'Message-ID': '<new3@x>', ...cite('claimed@x') })),
    ],
    [
      'a mail received long ago',
      () =>
        take(
          text('p4@x.example', { 'Message-ID': '<m7@x>', ...cite('m3@x') }),
          new Date('2025-01-02'),
        ),
    ],
    [
      'the owner’s own, from a Sent folder',
      async () => {
        const raw = text(me, { To: 'p5@x.example', 'Message-ID': '<new4@x>', ...cite('m8@x') });
        const source = { folder: 'Sent', fromSent: true };
        return (await acceptImport(deps, owner, raw, source, new Date('2025-03-01'))).deliveryId;
      },
    ],
  ])('reads none of it through: %s', async (_what, deliver) => {
    const id = await deliver();
    plans.length = 0;
    const started = performance.now();
    expect(await indexDelivery(deps, id)).toMatchObject({ attention: false });
    const took = performance.now() - started;
    expect(plans.length).toBeGreaterThan(10);
    const through = plans.flatMap((plan) =>
      scans(plan.Plan).map((scan) => `${scan}\n${plan['Query Text']}`),
    );
    expect(through).toEqual([]);
    // Every plan is logged here, which the server does not pay for.
    expect(took).toBeLessThan(2000);
  });

  it('deletes a message without reading the others for links to it', async () => {
    plans.length = 0;
    await deps.db
      .deleteFrom('messages')
      .where('id', '=', sql<string>`md5('m1234')::uuid`)
      .execute();
    expect(plans.length).toBeGreaterThan(3);
    expect(plans.flatMap((plan) => scans(plan.Plan))).toEqual([]);
  });
});
