/**
 * The largest things a reader can open. Against the server in a process of its own: it goes on
 * answering while it serves them, and stays within the memory its container has. And in process,
 * in a large mailbox: each request reads what it shows, not what the mailbox or a mail holds.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MessageView, ThreadView } from '@jodmai/core/api';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSession, SESSION_COOKIE } from '../../src/auth/sessions.ts';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { loadConfig } from '../../src/config.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import { createApp } from '../../src/http/app.ts';
import { acceptImport } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { addAddress } from '../../src/mail/addresses.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { testDatabase } from '../database.ts';
import { looked, type Plan, steps, watched } from '../plans.ts';

const MAILS = 2000;
/** What the container gets, and the longest the server may leave anybody waiting. */
const MEMORY = 400 * 1024 * 1024;
const HELD = 200;
/** More older mail, so that a request which reads the mailbox through shows it. */
const MORE = 20_000;
/** The most rows one request may read, when what it shows holds far fewer. */
const MOST_ROWS = 5_000;
/** And the most statements: one a mail holds no rows, and still takes seconds. */
const MOST_STATEMENTS = 40;

let db: Db;
let url: string;
let drop: () => Promise<void>;
let directory: string;
let server: ChildProcess;
let origin: string;
let cookie: string;
let thread: string;
let crowded: string;
const pictured: Record<'many' | 'full', string> = { many: '', full: '' };

/** A mail whose HTML shows `count` pictures of `bytes` each. */
function pictures(count: number, bytes: number): Uint8Array {
  const data = Buffer.alloc(bytes, 1).toString('base64').replace(/.{76}/g, '$&\r\n');
  const parts = Array.from(
    { length: count },
    (_, i) =>
      `--b\r\nContent-Type: image/png\r\nContent-Disposition: inline; filename="p${i}.png"\r\nContent-ID: <p${i}>\r\nContent-Transfer-Encoding: base64\r\n\r\n${data}\r\n`,
  );
  const shown = Array.from({ length: count }, (_, i) => `<img src="cid:p${i}">`).join('');
  return new TextEncoder().encode(
    `From: Sam <sam@somewhere.example>\r\nTo: me@example.org\r\nSubject: ${count} pictures\r\n` +
      `Content-Type: multipart/related; boundary=b\r\n\r\n--b\r\nContent-Type: text/html\r\n\r\n` +
      `${shown}\r\n${parts.join('')}--b--\r\n`,
  );
}

/** One conversation of many mails, put straight into the tables. */
async function conversation(owner: string): Promise<string> {
  const [{ id }] = (
    await sql<{ id: string }>`
      insert into threads (owner_id, subject_norm, participant_key, last_at)
      values (${owner}, 'long', '', timestamptz '2026-01-01' + ${MAILS} * interval '1 minute')
      returning id
    `.execute(db)
  ).rows as [{ id: string }];
  await sql`insert into blobs (sha256, size) values ('seed', 1)`.execute(db);
  await sql`
    insert into messages (id, owner_id, thread_id, blob, direction, fingerprint, message_id,
        in_reply_to, refs, from_addr, from_key, from_name, subject, topic, received_at, body_text,
        preview, has_html, has_layout, list_unsubscribe, spf, dkim, dmarc, verified, open,
        derived, index_version, created_seq)
      select md5('long' || i)::uuid, ${owner}, ${id}, 'seed', 'in', 'long' || i, 'long' || i || '@x',
          '{}', '{}', 'p' || (i % 40) || '@x.example', 'p' || (i % 40) || '@x.example',
          'Person ' || (i % 40), 'Re: long', 'long', timestamptz '2026-01-01' + i * interval '1 minute',
          repeat('words ', 200), repeat('words ', 30), false, false, false, 'unknown', 'unknown',
          'unknown', true, i % 2 = 0, 'done', 1, i
        from generate_series(1, ${sql.lit(MAILS)}) i
  `.execute(db);
  await sql`
    insert into message_participants (message_id, owner_id, role, position, address, address_key, name)
      select md5('long' || i)::uuid, ${owner}, role, position, 'p' || n || '@x.example',
          'p' || n || '@x.example', 'Person ' || n
        from generate_series(1, ${sql.lit(MAILS)}) i
        cross join lateral (
          select 'from' as role, 0 as position, i % 40 as n
          union all select 'to', g, g from generate_series(1, 20) g
        ) people
  `.execute(db);
  await sql`analyze`.execute(db);
  return id;
}

/** A conversation any stranger can send: two hundred mails to two thousand addresses each. */
async function crowd(owner: string): Promise<string> {
  const [{ id }] = (
    await sql<{ id: string }>`
      insert into threads (owner_id, subject_norm, participant_key, last_at)
      values (${owner}, 'crowd', '', timestamptz '2025-06-01')
      returning id
    `.execute(db)
  ).rows as [{ id: string }];
  await sql`
    insert into messages (id, owner_id, thread_id, blob, direction, fingerprint, message_id,
        in_reply_to, refs, from_addr, from_key, subject, topic, received_at, body_text, preview,
        has_html, has_layout, list_unsubscribe, spf, dkim, dmarc, verified, open, derived,
        index_version, created_seq)
      select md5('crowd' || i)::uuid, ${owner}, ${id}, 'seed', 'in', 'crowd' || i,
          'crowd' || i || '@x', '{}', '{}', 'many@x.example', 'many@x.example', 'Re: crowd',
          'crowd', timestamptz '2025-05-01' + i * interval '1 minute', 'words', 'words', false,
          false, false, 'unknown', 'unknown', 'unknown', true, true, 'done', 1, ${MAILS} + i
        from generate_series(1, 200) i
  `.execute(db);
  await sql`
    insert into message_participants (message_id, owner_id, role, position, address, address_key)
      select md5('crowd' || i)::uuid, ${owner}, role, position, 't' || position || '@x.example',
          't' || position || '@x.example'
        from generate_series(1, 200) i
        cross join generate_series(1, 1000) position
        cross join (values ('to'), ('cc')) roles (role)
  `.execute(db);
  await sql`analyze`.execute(db);
  return id;
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

beforeAll(async () => {
  const database = await testDatabase();
  drop = database.drop;
  url = database.url;
  db = createDb(url);
  await migrate(db);
  directory = await mkdtemp(join(tmpdir(), 'load-'));
  const owner = (
    await db
      .insertInto('users')
      .values({ name: 'Owner', role: 'owner' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  await addAddress(db, owner, 'me@example.org', false);
  thread = await conversation(owner);
  crowded = await crowd(owner);

  const reader = createMailReader();
  const blobs = fsBlobStore(join(directory, 'data'));
  const deps = { db, blobs, reader, log: { info: () => {}, error: () => {} } };
  for (const [name, mail] of [
    ['many', pictures(500, 20_000)],
    ['full', pictures(100, 150_000)],
  ] as const) {
    const source = { folder: 'Inbox', fromSent: false };
    const { deliveryId } = await acceptImport(deps, owner, mail, source, new Date());
    pictured[name] = (await indexDelivery(deps, deliveryId)).messageId ?? '';
  }
  await reader.close();

  cookie = `${SESSION_COOKIE}=${await createSession(db, owner, 'load', new Date(), null)}`;
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  // Node sizes its heap to the memory it is given: in a container of `MEMORY`, about this much.
  // On a big machine it would let dead objects pile up far past what the container holds.
  const heap = '--max-old-space-size=256';
  server = spawn(process.execPath, [heap, new URL('../../src/main.ts', import.meta.url).pathname], {
    env: {
      PATH: process.env.PATH,
      APP_URL: `http://localhost:${port}`,
      APP_KEY: randomBytes(32).toString('base64'),
      DATABASE_URL: database.url,
      DATA_DIR: join(directory, 'data'),
      WEB_DIR: directory,
      PORT: String(port),
    },
    stdio: 'ignore',
  });
  const up = () =>
    fetch(`${origin}/healthz`).then(
      (r) => r.ok,
      () => false,
    );
  for (let tries = 0; !(await up()); tries++) {
    if (tries > 400) throw new Error('the server did not start');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // The first request of a process pays for loading it, which is not what is measured here.
  await get('/api/threads?folder=inbox');
}, 120_000);

afterAll(async () => {
  server.kill();
  await db.destroy();
  await drop();
  await rm(directory, { recursive: true, force: true });
});

/**
 * The longest wait allowed: `HELD`, or more on a machine that is slow just now, as a fixed piece
 * of work done here tells. Work that blocks the server slows down with the machine as well.
 */
function allowed(): number {
  const data = Array.from({ length: 20_000 }, (_, id) => ({ id, words: 'words '.repeat(10) }));
  const started = performance.now();
  for (let i = 0; i < 3; i++) JSON.parse(JSON.stringify(data));
  return Math.max(HELD, 5 * (performance.now() - started));
}

/** Runs `work` while somebody else keeps knocking, who must never be left waiting long. */
async function answering(work: () => Promise<unknown>): Promise<void> {
  const most = allowed();
  let longest = 0;
  let working = true;
  const knocking = (async () => {
    while (working) {
      const asked = performance.now();
      await (await fetch(`${origin}/healthz`)).arrayBuffer();
      longest = Math.max(longest, performance.now() - asked);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  })();
  try {
    await work();
  } finally {
    working = false;
    await knocking;
  }
  expect(longest, 'the longest the server left anybody waiting').toBeLessThan(most);
}

async function get(path: string, expected = 200) {
  const response = await fetch(`${origin}${path}`, { headers: { cookie } });
  expect(response.status, path).toBe(expected);
  return response;
}

const json = async <T>(path: string, expected = 200) =>
  (await (await get(path, expected)).json()) as T;

describe('the largest things to open', () => {
  it('pages a conversation of two thousand mails', async () => {
    await answering(async () => {
      await json('/api/threads?folder=inbox');
      let page = await json<ThreadView>(`/api/threads/${thread}?folder=inbox`);
      const last = page.messages.at(-1)?.id;
      let count = page.messages.length;
      for (let pages = 0; page.earlier && pages < 200; pages++) {
        page = await json<ThreadView>(`/api/threads/${thread}?folder=inbox&before=${page.earlier}`);
        count += page.messages.length;
      }
      expect(count).toBe(MAILS);
      await json(`/api/messages/${last}`);
    });
  }, 120_000);

  it('opens a conversation with thousands of recipients on every mail', async () => {
    await answering(async () => {
      await json('/api/threads?folder=inbox');
      const page = await json<ThreadView>(`/api/threads/${crowded}?folder=inbox`);
      expect(page.messages.at(-1)?.unlisted).toBeGreaterThan(1800);
      await json(`/api/messages/${page.messages.at(-1)?.id}`);
    });
  }, 60_000);

  it('refuses the pictures of a mail with five hundred, at once', async () => {
    await answering(async () => {
      const view = await json<MessageView>(`/api/messages/${pictured.many}`);
      expect(view.picturesTooLarge).toBe(true);
      await json(`/api/attachments/${view.attachments[0]?.id}`, 413);
      await get(`/api/messages/${pictured.many}/raw`).then((r) => r.arrayBuffer());
    });
  });

  it('serves as many pictures as are shown, all asked for at once', async () => {
    const view = await json<MessageView>(`/api/messages/${pictured.full}`);
    expect(view.picturesTooLarge).toBe(false);
    await answering(async () => {
      const sizes = await Promise.all(
        view.attachments.map(async (a) => {
          const picture = await get(`/api/attachments/${a.id}`);
          return (await picture.arrayBuffer()).byteLength;
        }),
      );
      expect(sizes).toEqual(Array.from({ length: 100 }, () => 150_000));
    });
  }, 60_000);

  it('has stayed within the memory of its container', async () => {
    // Also through the work it does at its start: the mail seeded here has no conversation yet.
    await expect
      .poll(
        async () =>
          (
            await db
              .selectFrom('messages')
              .select('id')
              .where('chat_id', 'is', null)
              .limit(1)
              .execute()
          ).length,
        { timeout: 60_000, interval: 200 },
      )
      .toBe(0);
    const status = await readFile(`/proc/${server.pid}/status`, 'utf8');
    const peak = Number(/VmHWM:\s+(\d+) kB/.exec(status)?.[1]) * 1024;
    console.log(`peak resident: ${Math.round(peak / 2 ** 20)} MiB`);
    expect(peak).toBeLessThan(MEMORY);
  }, 90_000);
});

describe('what each of them reads', () => {
  const plans: Plan[] = [];
  let app: ReturnType<typeof createApp>;
  let reader: ReturnType<typeof createMailReader>;
  let watching: Db;

  beforeAll(async () => {
    // Older mail in the inbox, a conversation each, behind what the tests above opened.
    await sql`
      insert into threads (id, owner_id, subject_norm, participant_key, last_at)
      select md5('more' || i)::uuid, o.id, 'more ' || i, '', timestamptz '2024-01-01' + i * interval '1 minute'
        from generate_series(1, ${sql.lit(MORE)}) i cross join users o
    `.execute(db);
    await sql`
      insert into messages (id, owner_id, thread_id, blob, direction, fingerprint, message_id,
          in_reply_to, refs, from_addr, from_key, subject, topic, received_at, body_text, preview,
          has_html, has_layout, list_unsubscribe, spf, dkim, dmarc, verified, open, derived,
          index_version, created_seq)
        select md5('older' || i)::uuid, o.id, md5('more' || i)::uuid, 'seed', 'in', 'older' || i,
            'older' || i || '@x', '{}', '{}', 'p@x.example', 'p@x.example', 'older', 'older',
            timestamptz '2024-01-01' + i * interval '1 minute', 'words', 'words', false, false,
            false, 'unknown', 'unknown', 'unknown', true, true, 'done', 1, 10000 + i
          from generate_series(1, ${sql.lit(MORE)}) i cross join users o
    `.execute(db);
    await sql`
      insert into message_labels (message_id, label_id, owner_id)
      select m.id, l.id, m.owner_id from messages m
        join labels l on l.owner_id = m.owner_id and l.system = 'inbox'
        where m.message_id like 'older%'
    `.execute(db);
    // Each with a file, as mail has: an index nobody needs in an empty table goes unused.
    await sql`
      insert into attachments (message_id, owner_id, part_id, filename, content_type, size, placed)
      select id, owner_id, '2', 'a.pdf', 'application/pdf', 1, false from messages
        where message_id like 'older%'
    `.execute(db);
    await sql`analyze`.execute(db);
    reader = createMailReader();
    watching = watched(url, plans);
    app = createApp({
      db: watching,
      blobs: fsBlobStore(join(directory, 'data')),
      reader,
      log: { info: () => {}, error: () => {} },
      clock: () => new Date(),
      config: loadConfig({
        APP_URL: origin,
        APP_KEY: randomBytes(32).toString('base64'),
        DATABASE_URL: url,
      }),
      setupCode: 'none',
    });
  }, 120_000);

  afterAll(async () => {
    await reader.close();
    await watching.destroy();
  });

  /** What a request shows, and the rows of the database it read to show it. */
  async function read<T>(path: string, expected = 200) {
    plans.length = 0;
    const response = await app.request(`${origin}${path}`, { headers: { cookie } });
    expect(response.status, path).toBe(expected);
    const body = (await response.json()) as T;
    expect(plans.length, path).toBeGreaterThan(expected === 200 ? 3 : 1);
    expect(plans.length, path).toBeLessThan(MOST_STATEMENTS);
    const rows = steps(plans).reduce((sum, step) => sum + looked(step), 0);
    return { body, rows };
  }

  it('lists a page of the inbox without reading the mailbox through', async () => {
    const list = await read<{ items: unknown[] }>('/api/threads?folder=inbox');
    expect(list.body.items.length).toBeGreaterThan(10);
    expect(list.rows).toBeLessThan(MOST_ROWS);
  });

  it('pages a long conversation by what a page shows', async () => {
    const newest = await read<ThreadView>(`/api/threads/${thread}?folder=inbox`);
    expect(newest.rows).toBeLessThan(MOST_ROWS);
    const before = await read<ThreadView>(
      `/api/threads/${thread}?folder=inbox&before=${newest.body.earlier}`,
    );
    expect(before.rows).toBeLessThan(MOST_ROWS);
    expect((await read(`/api/messages/${newest.body.messages.at(-1)?.id}`)).rows).toBeLessThan(
      MOST_ROWS,
    );
  });

  it('opens a mail with hundreds of pictures without counting them over and over', async () => {
    for (const id of [pictured.many, pictured.full]) {
      expect((await read(`/api/messages/${id}`)).rows).toBeLessThan(MOST_ROWS);
    }
    const many = await read<MessageView>(`/api/messages/${pictured.many}`);
    const refused = await read(`/api/attachments/${many.body.attachments[0]?.id}`, 413);
    expect(refused.rows).toBeLessThan(MOST_ROWS);
  });

  it('reads of a crowded conversation the addresses of one page', async () => {
    // Every mail of it names two thousand: a page of twenty names forty thousand.
    const page = await read<ThreadView>(`/api/threads/${crowded}?folder=inbox`);
    expect(page.body.messages.length).toBeLessThanOrEqual(20);
    expect(page.rows).toBeLessThan(10 * MOST_ROWS);
  });
});
