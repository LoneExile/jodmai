/**
 * A fault at any step of taking a mail in, for any of its copies and in either order, and at
 * any step of making it anew: after the retries the mailbox is as if nothing had gone wrong.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { createDb } from '../../src/db/client.ts';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { rebuild } from '../../src/ingest/derived.ts';
import { openImport } from '../../src/ingest/imports.ts';
import { type IndexDeps, indexDelivery } from '../../src/ingest/index-message.ts';
import { runIndexer } from '../../src/ingest/runner.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { testDatabase } from '../database.ts';
import { ownedMailbox, snapshot } from './snapshot.ts';

let deps: IndexDeps;
let drop: () => Promise<void>;
let directory: string;
let owner: string;

beforeAll(async () => {
  const database = await testDatabase();
  drop = database.drop;
  owner = await ownedMailbox(database.url);
  directory = await mkdtemp(join(tmpdir(), 'faults-'));
  deps = {
    db: createDb(database.url),
    blobs: fsBlobStore(join(directory, 'data')),
    reader: createMailReader(),
    log: { info: () => {}, error: () => {} },
  };
});
afterAll(async () => {
  await deps.reader.close();
  await deps.db.destroy();
  await drop();
  await rm(directory, { recursive: true, force: true });
});

async function wipe() {
  await sql`
    truncate message_labels, message_participants, attachments, message_citations, deliveries,
      messages, threads, imports, person_addresses, people, changes, labels, blobs cascade
  `.execute(deps.db);
  await sql`delete from addresses where address <> 'me@example.org'`.execute(deps.db);
}

/** The same services, of which the step numbered `at` throws, once. */
function faulting(at: number) {
  let step = 0;
  let fired = false;
  const hit = () => {
    if (++step === at) {
      fired = true;
      throw new Error('a fault');
    }
  };
  const { db, blobs, reader } = deps;
  const faulty: IndexDeps = {
    ...deps,
    db: db.withPlugin({
      transformQuery: ({ node }) => {
        hit();
        return node;
      },
      transformResult: async ({ result }) => result,
    }),
    blobs: {
      ...blobs,
      put: async (bytes) => {
        hit();
        return blobs.put(bytes);
      },
      get: async (sha256) => {
        hit();
        return blobs.get(sha256);
      },
      has: async (sha256) => {
        hit();
        return blobs.has(sha256);
      },
    },
    reader: {
      ...reader,
      parse: async (raw, trusted) => {
        hit();
        return reader.parse(raw, trusted);
      },
      headers: async (raw, trusted) => {
        hit();
        return reader.headers(raw, trusted);
      },
    },
  };
  return { deps: faulty, fired: () => fired };
}

const bytes = (more: string[] = [], id = '<plan@example.com>', body = 'Shall we?') =>
  new TextEncoder().encode(
    [
      ...more,
      'From: bo@example.com',
      'To: me@example.org, cy@example.com',
      `Subject: ${more.length > 0 ? 'Re: ' : ''}plan`,
      `Message-ID: ${id}`,
      'Date: Tue, 01 Dec 2026 09:00:00 +0000',
      '',
      body,
      '',
    ].join('\r\n'),
  );

type Copy = (with_: IndexDeps) => Promise<string>;
const arrival =
  (key: string, to: string, raw: Uint8Array, minute = 0): Copy =>
  async (with_) =>
    (
      await acceptInbound(with_, owner, {
        key,
        from: 'bo@example.com',
        to,
        receivedAt: new Date(Date.UTC(2026, 11, 2, 9, minute)),
        auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
        raw: async () => raw,
      })
    ).deliveryId;
const found =
  (folder: string, raw: Uint8Array, importId: () => string): Copy =>
  async (with_) =>
    (
      await acceptImport(
        with_,
        owner,
        raw,
        { folder, fromSent: false, importId: importId() },
        new Date('2026-12-01T09:00:00Z'),
      )
    ).deliveryId;

let importId = '';
const run = () => importId;
/** Each way a mail comes in more than once; what follows the copies answers them. */
const SCENARIOS: Record<string, { copies: Copy[]; after: Copy[] }> = {
  'two addresses': {
    copies: [
      arrival('one', 'me@example.org', bytes()),
      arrival('two', 'shop@example.org', bytes()),
    ],
    after: [
      arrival(
        're',
        'me@example.org',
        bytes(['In-Reply-To: <plan@example.com>'], '<re@example.com>', 'Yes.'),
        5,
      ),
    ],
  },
  'two folders and an arrival': {
    copies: [
      found('Inbox', bytes(), run),
      found('Work', bytes(), run),
      arrival('new', 'me@example.org', bytes(), 1),
    ],
    after: [],
  },
};

const waiting = async () => {
  const { rows } = await sql<{ n: number }>`
    select (select count(*) from deliveries where state <> 'indexed')
         + (select count(*) from messages where derived <> 'done') as n
  `.execute(deps.db);
  return Number(rows[0]?.n);
};

/** The server, until nothing waits for it. */
async function retried() {
  const stop = new AbortController();
  const running = runIndexer(deps, stop.signal, { idleMs: 2, pauses: [1] });
  await expect.poll(waiting, { interval: 5, timeout: 20_000 }).toBe(0);
  stop.abort();
  await running;
}

/** Takes the copies in, in this order, and indexes them in that one, with these services. */
async function takeIn(
  with_: IndexDeps,
  { after }: { after: Copy[] },
  accepted: Copy[],
  reversed: boolean,
) {
  await wipe();
  importId = (await openImport(deps.db, owner, 'identity')).id;
  const ids: string[] = [];
  // Whoever offers a mail offers it again when that fails.
  for (const copy of [...accepted, ...after]) ids.push(await copy(with_).catch(() => copy(with_)));
  const order = ids.slice(0, accepted.length);
  if (reversed) order.reverse();
  for (const id of [...order, ...ids.slice(accepted.length)]) {
    await indexDelivery(with_, id).catch(() => {});
  }
  return ids;
}

const both = [false, true];

describe.each(Object.entries(SCENARIOS))('%s', (_name, scenario) => {
  it.each(both.flatMap((accept) => both.map((index) => ({ accept, index }))))(
    'is the same mailbox after a fault at every step (reversed: $accept, $index)',
    async ({ accept, index }) => {
      const copies = accept ? [...scenario.copies].reverse() : scenario.copies;
      // What it must come to does not depend on the order of indexing.
      await takeIn(deps, scenario, copies, false);
      await retried();
      const want = await snapshot(deps);
      let at = 1;
      for (; ; at++) {
        const fault = faulting(at);
        await takeIn(fault.deps, scenario, copies, index);
        await retried();
        expect(await snapshot(deps), `fault at step ${at}`).toEqual(want);
        if (!fault.fired()) break;
      }
      expect(at).toBeGreaterThan(30);
    },
    900_000,
  );
});

describe('making a message anew', () => {
  it('comes to the same whichever step of it throws', async () => {
    const scenario = SCENARIOS['two addresses'] as { copies: Copy[]; after: Copy[] };
    await takeIn(deps, scenario, scenario.copies, false);
    const want = await snapshot(deps);
    let at = 1;
    for (; ; at++) {
      await takeIn(deps, scenario, scenario.copies, false);
      await deps.db
        .updateTable('messages')
        .set({ derived: 'waiting', index_version: 0, body_text: '' })
        .execute();
      const fault = faulting(at);
      const { rows } = await sql<{ id: string }>`
        select id from messages order by received_at
      `.execute(deps.db);
      for (const { id } of rows) await rebuild(fault.deps, id).catch(() => {});
      await retried();
      expect(await snapshot(deps), `fault at step ${at}`).toEqual(want);
      if (!fault.fired()) break;
    }
    expect(at).toBeGreaterThan(30);
  }, 900_000);
});
