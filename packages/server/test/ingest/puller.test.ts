import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudflareInbound } from '@jodmai/providers/cloudflare/inbound';
import { POKE_HEADER, pokeSignature } from '@jodmai/providers/cloudflare/wire';
import { memoryObjectStore } from '@jodmai/providers/object-store';
import type { ObjectStore } from '@jodmai/providers/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { loadConfig } from '../../src/config.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import { createApp } from '../../src/http/app.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { createPullStatus, type PullerDeps, pullOnce, runPuller } from '../../src/ingest/puller.ts';
import { addAddress } from '../../src/mail/addresses.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { jsonOf } from '../auth/app.ts';
import { testDatabase } from '../database.ts';

const SECRET = 'a-poke-secret-for-tests';
const MINUTE = 60_000;

let database: Awaited<ReturnType<typeof testDatabase>>;
let drops: (() => Promise<void>)[];
let directory: string;
let bucket: ObjectStore;
let deps: PullerDeps;
let owner: string;
let logged: string[];
const clock = { now: new Date() };
const running: AbortController[] = [];
const loops: Promise<void>[] = [];

beforeEach(async () => {
  database = await testDatabase();
  drops = [database.drop];
  const db = createDb(database.url);
  await migrate(db);
  directory = await mkdtemp(join(tmpdir(), 'pull-'));
  logged = [];
  clock.now = new Date();
  bucket = memoryObjectStore();
  deps = {
    db,
    blobs: fsBlobStore(directory),
    reader: createMailReader(),
    log: { info: (m) => void logged.push(m), error: (m) => void logged.push(m) },
    source: cloudflareInbound(bucket),
    status: createPullStatus(() => clock.now),
  };
  owner = (
    await db
      .insertInto('users')
      .values({ name: 'Ann', role: 'owner' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  await addAddress(db, owner, 'me@example.org', false);
});

afterEach(async () => {
  for (const stop of running.splice(0)) stop.abort();
  await Promise.all(loops.splice(0));
  await deps.reader.close();
  await deps.db.destroy();
  for (const drop of drops) await drop();
  await rm(directory, { recursive: true, force: true });
});

/** What the Worker leaves for one arriving mail. */
async function arrive(subject: string, headers: string[] = [], at = Date.now()) {
  const key = `${at}-${randomUUID()}.eml`;
  const raw = [
    ...headers,
    'From: bo@example.com',
    'To: me@example.org',
    `Subject: ${subject}`,
    `Message-ID: <${subject.replaceAll(' ', '.')}@example.com>`,
    '',
    'Hello.',
    '',
  ].join('\r\n');
  await bucket.put(`inbound/${key}`, new TextEncoder().encode(raw), {
    from: 'bo@example.com',
    to: 'me@example.org',
    v: '1',
  });
  return key;
}

const passed =
  'Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=example.com; spf=pass';

const take = () => pullOnce(deps, owner, new AbortController().signal);

/** As the server's indexer would. */
async function index() {
  const pending = await deps.db
    .selectFrom('deliveries')
    .select('id')
    .where('state', '=', 'pending')
    .execute();
  for (const { id } of pending) {
    await indexDelivery({ ...deps, trustedAuthServId: 'mx.cloudflare.net' }, id);
  }
}

const subjects = async (db: Db = deps.db) =>
  (await db.selectFrom('messages').select('subject').orderBy('subject').execute()).map(
    (message) => message.subject,
  );

const under = async (prefix: string) =>
  (await bucket.list(prefix, 100)).map((object) => object.key.slice(prefix.length));

function run(pauseMs: number) {
  const stop = new AbortController();
  running.push(stop);
  loops.push(runPuller(deps, stop.signal, pauseMs, pauseMs));
}

function serve() {
  const config = loadConfig({
    APP_URL: 'http://localhost:3000',
    APP_KEY: randomBytes(32).toString('base64'),
    DATABASE_URL: database.url,
    POKE_SECRET: SECRET,
  });
  const app = createApp({
    ...deps,
    config,
    setupCode: null,
    pull: deps.status,
    clock: () => clock.now,
  });
  return {
    async health() {
      const response = await app.request('/healthz');
      return { status: response.status, body: await jsonOf<Record<string, unknown>>(response) };
    },
    async poke(header?: string) {
      const response = await app.request('/api/poke', {
        method: 'POST',
        headers: header ? { [POKE_HEADER]: header } : {},
      });
      return response.status;
    },
  };
}

async function signed({ secret = SECRET, at = 0, nonce = randomUUID() } = {}) {
  const t = Math.floor(clock.now.getTime() / 1000) + at;
  return `t=${t},n=${nonce},v1=${await pokeSignature(secret, t, nonce, '')}`;
}

describe('fetching arrived mail', () => {
  it('takes it into the mailbox, unread, and only then files it under done/', async () => {
    const key = await arrive('first', [passed]);
    await take();
    expect(await under('inbound/')).toEqual([]);
    expect(await under('done/')).toEqual([key]);
    await index();
    expect(
      await deps.db.selectFrom('messages').select(['subject', 'seen', 'verified']).execute(),
    ).toEqual([{ subject: 'first', seen: false, verified: true }]);
  });

  it('leaves it where it waits while it cannot be kept', async () => {
    const key = await arrive('kept waiting');
    const away = createDb('postgres://nobody@127.0.0.1:1/none', 500);
    await pullOnce({ ...deps, db: away }, owner, new AbortController().signal);
    await away.destroy();
    expect(await under('inbound/')).toEqual([key]);
    await take();
    expect(await under('inbound/')).toEqual([]);
  });

  it('is not held up by one that cannot be read out of the bucket, which stays', async () => {
    const bad = await arrive('bad', [], clock.now.getTime() - 7 * MINUTE);
    await arrive('good');
    deps.source = cloudflareInbound({
      ...bucket,
      get: (key) => (key.endsWith(bad) ? Promise.reject(new Error('gone bad')) : bucket.get(key)),
    });
    await take();
    await take();
    await index();
    expect(await subjects()).toEqual(['good']);
    expect(await under('inbound/')).toEqual([bad]);
    expect(deps.status.oldestPending?.getTime()).toBe(clock.now.getTime() - 7 * MINUTE);
    expect(logged.join()).toContain(bad);
  });

  it('brings back after a restore what came since the backup, once, and no purged mail', async () => {
    await arrive('a kept');
    await arrive('b purged');
    await arrive('c lost bytes');
    await take();
    await index();
    // A purge takes the message and keeps the record of its delivery.
    await deps.db.deleteFrom('messages').where('subject', '=', 'b purged').execute();
    const lost = await deps.db
      .selectFrom('messages')
      .select('blob')
      .where('subject', '=', 'c lost bytes')
      .executeTakeFirstOrThrow();

    // The backup: the database as it is now.
    await deps.db.destroy();
    const backup = await testDatabase(undefined, database.name);
    drops.push(backup.drop);
    deps.db = createDb(database.url);
    await arrive('d since');
    await take();
    await index();
    expect(await subjects()).toEqual(['a kept', 'c lost bytes', 'd since']);

    // The restore, with one message's bytes missing from the disk too.
    await deps.db.destroy();
    deps.db = createDb(backup.url);
    await deps.blobs.delete(lost.blob);
    expect(await subjects()).toEqual(['a kept', 'c lost bytes']);
    run(10);
    await expect.poll(async () => deps.blobs.has(lost.blob)).toBe(true);
    await expect
      .poll(async () => (await deps.db.selectFrom('deliveries').select('id').execute()).length)
      .toBe(4);
    await index();
    expect(await subjects()).toEqual(['a kept', 'c lost bytes', 'd since']);
  });
});

describe('bringing back', () => {
  it('tries again what it could not the first time', async () => {
    await arrive('kept');
    await take();
    await index();
    await deps.db.deleteFrom('messages').execute();
    await deps.db.deleteFrom('deliveries').execute();
    let faults = 1;
    deps.source = cloudflareInbound({
      ...bucket,
      get: (key) => {
        if (key.startsWith('done/') && faults-- > 0) return Promise.reject(new Error('passing'));
        return bucket.get(key);
      },
    });
    run(10);
    await expect
      .poll(async () => (await deps.db.selectFrom('deliveries').select('id').execute()).length)
      .toBe(1);
    expect(logged.join()).toContain('failed');
  });
});

describe('health', () => {
  it('fails once no look has succeeded for ten minutes', async () => {
    const server = serve();
    await take();
    clock.now = new Date(clock.now.getTime() + 9 * MINUTE);
    expect((await server.health()).status).toBe(200);
    clock.now = new Date(clock.now.getTime() + 2 * MINUTE);
    expect(await server.health()).toMatchObject({ status: 503, body: { ok: false } });
    await take();
    expect(await server.health()).toMatchObject({
      status: 200,
      body: { ok: true, lastPullAt: clock.now.toISOString(), oldestPendingSeconds: null },
    });
  });

  it('owes no look while there is no account to take mail', async () => {
    await deps.db.deleteFrom('users').execute();
    clock.now = new Date(clock.now.getTime() + 60 * MINUTE);
    run(10);
    await expect.poll(async () => (await serve().health()).status).toBe(200);
  });

  it('warns when mail arrives with no verdict on its sender, not for one odd mail', async () => {
    const server = serve();
    await arrive('unjudged', [], clock.now.getTime() - 3 * MINUTE);
    await take();
    await index();
    expect((await server.health()).body).toMatchObject({
      warnings: ['arriving mail carries no sender verdicts'],
      workerVersion: '1',
    });
    await arrive('judged', [passed], clock.now.getTime() - 2 * MINUTE);
    await arrive('odd', [], clock.now.getTime() - MINUTE);
    await take();
    await index();
    expect((await server.health()).body).toMatchObject({ warnings: [] });
  });

  it('warns when mail has waited long that cannot be taken in', async () => {
    const server = serve();
    await arrive('stuck', [], clock.now.getTime() - 11 * MINUTE);
    deps.blobs = { ...deps.blobs, put: () => Promise.reject(new Error('disk full')) };
    await take();
    expect((await server.health()).body).toMatchObject({
      warnings: ['mail is waiting that cannot be taken in'],
    });
  });
});

describe('the poke', () => {
  it('has mail fetched at once', async () => {
    const server = serve();
    run(10 * MINUTE);
    await expect.poll(() => deps.status.lastPullAt).not.toBeNull();
    await arrive('pushed');
    expect(await server.poke(await signed())).toBe(204);
    await expect.poll(() => under('inbound/')).toEqual([]);
  });

  it('is taken only from one who holds the secret, once, and soon after signing', async () => {
    const server = serve();
    const good = await signed();
    expect(await server.poke(good)).toBe(204);
    for (const header of [
      good,
      await signed({ secret: 'another-secret-altogether' }),
      await signed({ at: -301 }),
      await signed({ at: 301 }),
      `${await signed()}0`,
      'nonsense',
      undefined,
    ]) {
      expect(await server.poke(header), header).toBe(401);
    }
    expect(await server.poke(await signed({ at: -290 }))).toBe(204);
  });
});
