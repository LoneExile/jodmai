import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Inbound } from '@jodmai/providers/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { blobPath } from '../../src/blobs/index.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { testDatabase } from '../database.ts';

let db: Db;
let drop: () => Promise<void>;
let directory: string;
let owner: string;

beforeEach(async () => {
  const database = await testDatabase();
  drop = database.drop;
  db = createDb(database.url);
  await migrate(db);
  directory = await mkdtemp(join(tmpdir(), 'blobs-'));
  owner = (
    await db
      .insertInto('users')
      .values({ name: 'Ann', role: 'owner' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
});

afterEach(async () => {
  await db.destroy();
  await drop();
  await rm(directory, { recursive: true, force: true });
});

const deps = () => ({ db, blobs: fsBlobStore(directory) });
const inbound = (key: string, to = 'me@example.org', text = 'Subject: a\r\n\r\nb\r\n') => {
  let reads = 0;
  const message: Inbound = {
    key,
    from: 'ann@example.com',
    to,
    receivedAt: new Date('2026-12-01T00:00:00Z'),
    auth: { spf: 'pass', dkim: 'none', dmarc: 'pass' },
    raw: async () => {
      reads++;
      return new TextEncoder().encode(text);
    },
  };
  return { message, reads: () => reads };
};
const deliveries = () => db.selectFrom('deliveries').selectAll().orderBy('source_key').execute();

describe('acceptInbound', () => {
  it('stores the bytes, then one row, however often a message is offered', async () => {
    const first = inbound('1-a.eml');
    const accepted = await acceptInbound(deps(), owner, first.message);
    expect(accepted.duplicate).toBe(false);
    const again = await acceptInbound(deps(), owner, first.message);
    expect(again).toEqual({ deliveryId: accepted.deliveryId, duplicate: true });
    expect(first.reads()).toBe(1);
    const [row, ...rest] = await deliveries();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      source_key: '1-a.eml',
      envelope_from: 'ann@example.com',
      envelope_to: 'me@example.org',
      dmarc: 'pass',
      state: 'pending',
      folder: null,
    });
    expect(await deps().blobs.has((row as { blob: string }).blob)).toBe(true);
  });

  it('makes one row when the same message is offered twice at once', async () => {
    const { message } = inbound('1-a.eml');
    const results = await Promise.all([
      acceptInbound(deps(), owner, message),
      acceptInbound(deps(), owner, message),
    ]);
    expect(results.map((r) => r.duplicate).sort()).toEqual([false, true]);
    expect(await deliveries()).toHaveLength(1);
  });

  it('records nothing when the bytes cannot be kept, and does on the next try', async () => {
    const { message } = inbound('1-a.eml');
    const broken = {
      db,
      blobs: {
        ...fsBlobStore(directory),
        put: async () => {
          throw new Error('disk full');
        },
      },
    };
    await expect(acceptInbound(broken, owner, message)).rejects.toThrow('disk full');
    expect(await deliveries()).toEqual([]);
    expect((await acceptInbound(deps(), owner, message)).duplicate).toBe(false);
  });

  it('puts lost bytes back when the message is offered again', async () => {
    const { message } = inbound('1-a.eml');
    await acceptInbound(deps(), owner, message);
    const [row] = await deliveries();
    const sha256 = (row as { blob: string }).blob;
    await rm(join(directory, blobPath(sha256)));
    expect((await acceptInbound(deps(), owner, message)).duplicate).toBe(true);
    expect(await deps().blobs.has(sha256)).toBe(true);
  });
});

describe('acceptImport', () => {
  const raw = new TextEncoder().encode('Subject: old\r\n\r\nx\r\n');

  it('keeps one delivery for each folder a message is in', async () => {
    const at = new Date('2026-12-01T00:00:00Z');
    const inbox = { folder: 'Inbox', fromSent: false };
    expect((await acceptImport(deps(), owner, raw, inbox, at)).duplicate).toBe(false);
    expect((await acceptImport(deps(), owner, raw, inbox, at)).duplicate).toBe(true);
    await acceptImport(deps(), owner, raw, { folder: 'Sent', fromSent: true }, at);
    expect((await deliveries()).map((d) => [d.folder, d.from_sent, d.envelope_to])).toEqual([
      ['Inbox', false, null],
      ['Sent', true, null],
    ]);
  });
});
