import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { manyParts } from '../../../../test/corpus/large.ts';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { type ImportOptions, importMail } from '../../src/cli/import.ts';
import { loadConfig } from '../../src/config.ts';
import { createDb } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import { createApp } from '../../src/http/app.ts';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { openImport } from '../../src/ingest/imports.ts';
import { type IndexDeps, indexDelivery } from '../../src/ingest/index-message.ts';
import { runIndexer } from '../../src/ingest/runner.ts';
import { addAddress } from '../../src/mail/addresses.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { jsonOf } from '../auth/app.ts';
import { testDatabase } from '../database.ts';

let deps: IndexDeps;
let drop: () => Promise<void>;
let directory: string;
let owner: string;
let logged: string[];

const user = async (name: string, role: 'owner' | 'member') =>
  (
    await deps.db
      .insertInto('users')
      .values({ name, role })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;

beforeEach(async () => {
  const database = await testDatabase();
  drop = database.drop;
  const db = createDb(database.url);
  await migrate(db);
  directory = await mkdtemp(join(tmpdir(), 'import-'));
  logged = [];
  deps = {
    db,
    blobs: fsBlobStore(join(directory, 'data')),
    reader: createMailReader(),
    log: { info: (m) => void logged.push(m), error: (m) => void logged.push(m) },
  };
  owner = await user('Ann', 'owner');
  await addAddress(db, owner, 'me@example.org', false);
});

afterEach(async () => {
  await deps.reader.close();
  await deps.db.destroy();
  await drop();
  await rm(directory, { recursive: true, force: true });
});

/** A mail with its headers as given, in the lines of an mbox. */
const eml = (subject: string, more: string[] = [], body = 'Hello.') =>
  [
    ...more,
    'From: bo@example.com',
    'To: me@example.org',
    `Subject: ${subject}`,
    `Message-ID: <${subject.slice(0, 40).replaceAll(' ', '.')}@example.com>`,
    '',
    body,
    '',
  ].join('\n');
const FROM = 'From bo@example.com Tue Dec  1 09:00:00 2026';
const mbox = (...mails: string[]) => mails.map((mail) => `${FROM}\n${mail}\n`).join('');

async function put(name: string, content: string | Uint8Array) {
  const path = join(directory, 'in', name);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, content);
  return path;
}
const run = (options: ImportOptions = {}, path = join(directory, 'in')) =>
  importMail(deps, owner, path, { pauses: [5, 10], ...options });

const COUNTS =
  /^(.+): (\d+) found = (\d+) stored \+ (\d+) already there \+ (\d+) need attention \+ (\d+) unreadable$/;
/** The counts of each file and of all, each of which must add up. */
function counts(): Record<string, number[]> {
  const found: Record<string, number[]> = {};
  for (const line of logged) {
    const match = COUNTS.exec(line);
    if (!match) continue;
    const [all = 0, ...parts] = match.slice(2).map(Number);
    expect(
      parts.reduce((sum, part) => sum + part, 0),
      line,
    ).toBe(all);
    found[match[1] as string] = [all, ...parts];
  }
  return found;
}

const listed = async () => {
  const rows = await deps.db
    .selectFrom('messages')
    .select(['id', 'subject', 'seen', 'starred', 'derived', 'direction'])
    .orderBy('subject')
    .orderBy('id')
    .execute();
  const labels = await deps.db
    .selectFrom('message_labels')
    .innerJoin('labels', 'labels.id', 'label_id')
    .select(['message_id', 'system', 'name'])
    .orderBy('name')
    .execute();
  return rows.map(({ id, ...row }) => ({
    ...row,
    labels: labels
      .filter((label) => label.message_id === id)
      .map((label) => label.system ?? label.name),
  }));
};
const subjects = async () => (await listed()).map((message) => message.subject);

describe('one bad mail', () => {
  it('never stops the rest, whatever it is that breaks', async () => {
    const far = 'Received: by a.example;-100000-01-01T00:00:00Z';
    const nested = new TextDecoder().decode(manyParts(3000));
    const bad = [
      eml('received before time', [far]),
      eml('written before time', ['Date: Sat, 01 Jan -100000 00:00:00 +0000']),
      eml('written after time', ['Date: 1 Jan 3000 00:00:00 +0000']),
      eml('no real date', ['Date: the other day']),
      eml('nul \0 bytes', ['X-Nul: a\0b'], 'b\0dy'),
      eml(`long ${'x'.repeat(100_000)}`, [`References: <${'ก'.repeat(5000)}@x>`]),
      eml('many', [`Cc: ${Array.from({ length: 5000 }, (_, i) => `p${i}@x.example`).join(', ')}`]),
      eml('half a letter', ['X-Odd: =?utf-8?B?7aCA?=', 'To: =?utf-8?B?7aCA?= <q@x.example>']),
      eml('unknown charset', ['Content-Type: text/plain; charset=nothing-9000']),
      nested,
      eml('poison'),
      eml('unstorable'),
    ];
    // The date on the mbox line itself.
    const path = await put(
      'Inbox.mbox',
      `${mbox(...bad)}From bo@example.com -100000-01-01T00:00:00Z\nSubject: line\n\nx\n\n${mbox(eml('the good one'))}`,
    );
    const { parse } = deps.reader;
    deps.reader = {
      ...deps.reader,
      // One that breaks our own code further on.
      parse: async (raw, trusted) => {
        const mail = await parse(raw, trusted);
        return mail.subject === 'poison' ? { ...mail, to: null as never } : mail;
      },
    };
    const { put: store } = deps.blobs;
    deps.blobs = {
      ...deps.blobs,
      put: async (bytes) => {
        if (new TextDecoder().decode(bytes).includes('unstorable')) throw new Error('refused');
        return store(bytes);
      },
    };

    expect(await run({}, path)).toBe(1);
    expect(await subjects()).toContain('the good one');
    const total = counts().total as number[];
    expect(total[0]).toBeGreaterThanOrEqual(bad.length);
    // The poisoned one and the one that could not be stored.
    expect(total[3]).toBe(2);
    expect(logged.join('\n')).not.toMatch(/\n\s+at /);

    logged = [];
    await run({}, path);
    expect(await subjects()).toContain('the good one');
    expect(counts().total?.[1]).toBe(0);
  }, 120_000);
});

describe('an import only adds', () => {
  const arrived = async (text: string) => {
    const raw = new TextEncoder().encode(text);
    const { deliveryId } = await acceptInbound(deps, owner, {
      key: 'live.eml',
      from: 'bo@example.com',
      to: 'me@example.org',
      receivedAt: new Date(),
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
      raw: async () => raw,
    });
    await indexDelivery(deps, deliveryId);
  };

  it.each(['Trash', 'Junk', 'Sent', 'Work'])(
    'leaves a mail that is there as it is, for a copy in %s',
    async (folder) => {
      // The owner's own, so that a Sent copy is taken at all.
      const text = eml('here already').replace('From: bo@example.com', 'From: me@example.org');
      await arrived(text);
      await deps.db.updateTable('messages').set({ starred: true }).execute();
      const before = await listed();
      await put(`${folder}/a.eml`, text);
      await run();
      expect(await listed()).toEqual(before);
      expect(counts().total).toEqual([1, 0, 1, 0, 0]);
    },
  );

  it('lets a copy outside Bin and Spam win within one import', async () => {
    const text = eml('two places');
    await put('Bin/a.eml', text);
    await put('Inbox/a.eml', text);
    await put('Junk/a.eml', text);
    await put('Work/a.eml', text);
    await run();
    expect(await listed()).toEqual([
      expect.objectContaining({ subject: 'two places', labels: ['inbox', 'Work'], seen: true }),
    ]);
    expect(counts().total).toEqual([4, 1, 3, 0, 0]);
  });

  it('does not take another account’s mail for a copy', async () => {
    const bo = await user('Bo', 'member');
    const raw = new TextEncoder().encode(eml('newsletter'));
    for (const who of [owner, bo]) {
      const accepted = await acceptImport(
        deps,
        who,
        raw,
        { folder: 'Inbox', fromSent: false },
        new Date(),
      );
      // What another account holds is no copy: each gets the message.
      expect(accepted.isNew).toBe(true);
      expect((await indexDelivery(deps, accepted.deliveryId)).messageId).not.toBeNull();
    }
  });
});

describe('an import that was interrupted', () => {
  const dated = (subject: string, more: string[] = []) =>
    eml(subject, ['Received: by mx.example; Tue, 01 Dec 2026 09:00:00 +0000', ...more]);
  /** Mail filed in several places, so that what comes later still has labels to add. */
  async function filed() {
    const trip = dated('trip').replace('From: bo@example.com', 'From: me@example.org');
    const reply = dated('Re: trip', ['In-Reply-To: <trip@example.com>']);
    await put('Sent/1.eml', trip);
    await put('Inbox.mbox', mbox(trip, reply, dated('news')));
    await put('Work/1.eml', reply);
    await put('Work/2.eml', dated('news'));
    // No date anywhere: its place in the files.
    await put('Trips/1.eml', eml('undated'));
    await put('Trips/2.eml', trip);
  }
  const MAILS = 8;

  /** Stops the import while the `n`th mail is in hand. */
  async function abortedAt(n: number, options: ImportOptions = {}) {
    const stop = new AbortController();
    const blobs = deps.blobs;
    let puts = 0;
    deps.blobs = {
      ...blobs,
      has: blobs.has,
      put: async (bytes) => {
        if (++puts === n) stop.abort();
        return blobs.put(bytes);
      },
    };
    await run({ ...options, signal: stop.signal });
    deps.blobs = blobs;
  }

  const state = async () => ({
    messages: (await listed()).map((message) => ({ ...message, id: undefined })),
    received: (
      await deps.db.selectFrom('messages').select('received_at').orderBy('subject').execute()
    ).map((row) => row.received_at),
  });
  const forget = async () => {
    for (const table of ['deliveries', 'messages', 'threads', 'imports', 'people'] as const) {
      await deps.db.deleteFrom(table).execute();
    }
  };

  it('comes to the same as one that was not, wherever it stopped', async () => {
    await filed();
    expect(await run()).toBe(0);
    const want = (await state()).messages;
    expect(want.map((m) => [m.subject, m.labels])).toEqual([
      ['news', ['inbox', 'Work']],
      ['Re: trip', ['inbox', 'Work']],
      ['trip', ['inbox', 'Trips']],
      ['undated', ['Trips']],
    ]);
    // A copy of the same mail is one delivery, so fewer bytes are written than mails read.
    for (let n = 1; n < MAILS; n++) {
      await forget();
      await abortedAt(n);
      expect(await run(), `stopped at ${n}`).toBe(0);
      expect((await state()).messages, `stopped at ${n}`).toEqual(want);
    }
  }, 120_000);

  it('gives an undated mail the same time when it is run again', async () => {
    await filed();
    await abortedAt(4);
    const first = (await state()).received;
    await run();
    expect((await state()).received).toEqual(expect.arrayContaining(first));
  });

  it('gives a marked message what it still owes, and leaves the marks', async () => {
    await filed();
    // Sent, then Inbox: all three are there, none has all its labels yet.
    await abortedAt(4);
    await deps.db
      .updateTable('messages')
      .set({ starred: true, seen: false })
      .where('subject', '=', 'news')
      .execute();
    await run();
    expect((await listed()).map((m) => [m.subject, m.seen, m.starred, m.labels])).toEqual([
      ['news', false, true, ['inbox', 'Work']],
      ['Re: trip', true, false, ['inbox', 'Work']],
      ['trip', true, false, ['inbox', 'Trips']],
      ['undated', true, false, ['Trips']],
    ]);
  });

  it('does not bring back to the inbox what the owner has moved', async () => {
    await filed();
    // Only the sent copy of the first mail is in.
    await abortedAt(1);
    const { id } = await deps.db.selectFrom('messages').select('id').executeTakeFirstOrThrow();
    const bin = await deps.db
      .insertInto('labels')
      .values({ owner_id: owner, name: 'trash', color: null, system: 'trash' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await deps.db
      .insertInto('message_labels')
      .values({ message_id: id, label_id: bin.id, owner_id: owner })
      .execute();
    await run();
    expect((await listed()).find((m) => m.subject === 'trip')?.labels).toEqual(['trash', 'Trips']);
  });

  it('changes nothing once it has finished, however often it is run', async () => {
    await filed();
    await run();
    const work = await deps.db
      .selectFrom('labels')
      .select('id')
      .where('name', '=', 'Work')
      .executeTakeFirstOrThrow();
    await deps.db.deleteFrom('message_labels').where('label_id', '=', work.id).execute();
    await deps.db.updateTable('messages').set({ seen: false }).execute();
    const before = await state();
    logged = [];
    expect(await run()).toBe(0);
    expect(await state()).toEqual(before);
    expect(counts().total).toEqual([MAILS, 0, MAILS, 0, 0]);
  });
});

describe('what is in the files', () => {
  it('is found however the file begins, and unsure places are named', async () => {
    await put('Inbox.mbox', `\ufeff\n${mbox(eml('one'), eml('two', [], 'Hi,\n\nFrom now on.\n'))}`);
    await put('Inbox/a.eml', `${FROM}\n${eml('three')}`);
    await put('Old.mbox', `${mbox(eml('four', [], `x\n\nFrom the office\nNote: keys.`))}`);
    expect(await run()).toBe(0);
    expect(await subjects()).toEqual(['four', 'one', 'three', 'two']);
    const inbox = (await listed()).filter((message) => message.labels.includes('inbox'));
    expect(inbox.map((message) => message.subject)).toEqual(['one', 'three', 'two']);
    expect(logged).toContainEqual(
      expect.stringMatching(/^Old\.mbox: message 1 \(line \d+\) may contain two mails$/),
    );
  });

  it('is an error, by name, where no mail is', async () => {
    const zip = await put('takeout.zip', `PK\x03\x04${'z'.repeat(2000)}`);
    expect(await run({}, zip)).toBe(1);
    expect(await subjects()).toEqual([]);
    expect(logged).toContain('no mail taken from takeout.zip: no mail found in it');
    logged = [];
    await mkdir(join(directory, 'empty'));
    expect(await run({}, join(directory, 'empty'))).toBe(1);
    expect(logged.join('\n')).toContain('no mail found under');
  });
});

describe('the numbers', () => {
  it('add up in each file and in all', async () => {
    await put('Inbox.mbox', mbox(eml('a'), eml('a'), eml('a', ['X-Trace: 2']), eml('b')));
    await put('Inbox/c.eml', eml('c'));
    expect(await run()).toBe(0);
    expect(counts()).toEqual({
      'Inbox.mbox': [4, 2, 2, 0, 0],
      'Inbox/c.eml': [1, 1, 0, 0, 0],
      total: [5, 3, 2, 0, 0],
    });
  });

  it('are given when the disk fills, with the command to go on', async () => {
    const path = await put(
      'In box.mbox',
      mbox(...['a', 'b', 'c', 'd', 'e', 'f'].map((s) => eml(s))),
    );
    const blobs = deps.blobs;
    let puts = 0;
    deps.blobs = {
      ...blobs,
      put: async (bytes) => {
        if (++puts > 1) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
        return blobs.put(bytes);
      },
    };
    expect(await run({ label: 'Inbox' }, path)).toBe(1);
    expect(counts().total).toEqual([4, 1, 0, 3, 0]);
    expect(logged).toContain(
      `stopped early: 3 messages in a row could not be taken in (ENOSPC). Continue with: jodmai import '${path}' --label Inbox`,
    );
    deps.blobs = blobs;
    logged = [];
    expect(await run({ label: 'Inbox' }, path)).toBe(0);
    expect(counts().total).toEqual([6, 5, 1, 0, 0]);
  });

  it('are given when it is interrupted', async () => {
    const path = await put('Inbox.mbox', mbox(...['a', 'b', 'c', 'd'].map((s) => eml(s))));
    const stop = new AbortController();
    const blobs = deps.blobs;
    let puts = 0;
    deps.blobs = {
      ...blobs,
      put: async (bytes) => {
        if (++puts === 2) stop.abort();
        return blobs.put(bytes);
      },
    };
    expect(await run({ signal: stop.signal }, path)).toBe(1);
    expect(counts().total).toEqual([2, 2, 0, 0, 0]);
    expect(logged).toContain(`stopped early: interrupted. Continue with: jodmai import ${path}`);
  });
});

describe('a brief fault', () => {
  it('is tried again while the server runs, and healthz counts what waits', async () => {
    const raw = new TextEncoder().encode(eml('healthy'));
    await acceptImport(deps, owner, raw, { folder: 'Inbox', fromSent: false }, new Date());
    const config = loadConfig({
      APP_URL: 'http://localhost:3000',
      APP_KEY: randomBytes(32).toString('base64'),
      DATABASE_URL: 'postgres://unused',
    });
    const app = createApp({ ...deps, config, setupCode: null, clock: () => new Date() });
    const waiting = async () =>
      (await jsonOf<{ waiting: number }>(await app.request('/healthz'))).waiting;
    expect(await waiting()).toBe(1);

    const blobs = deps.blobs;
    let reads = 0;
    deps.blobs = {
      ...blobs,
      get: async (sha) => {
        if (++reads <= 2) throw new Error('503');
        return blobs.get(sha);
      },
    };
    const stop = new AbortController();
    const running = runIndexer(deps, stop.signal, { idleMs: 10, pauses: [20, 40] });
    await expect
      .poll(async () => (await listed()).map((m) => [m.subject, m.derived]))
      .toEqual([['healthy', 'done']]);
    stop.abort();
    await running;
    expect(reads).toBeGreaterThanOrEqual(3);
    expect(await waiting()).toBe(0);
  });

  it('keeps a mail read, with every folder, when its first try failed', async () => {
    const raw = new TextEncoder().encode(eml('two folders').replace(/\n/g, '\r\n'));
    const run = await openImport(deps.db, owner, 'identity');
    const found = (folder: string) =>
      acceptImport(deps, owner, raw, { folder, fromSent: false, importId: run.id }, new Date());
    const inbox = await found('Inbox');
    const work = await found('Work');
    const blobs = deps.blobs;
    deps.blobs = {
      ...blobs,
      get: async () => {
        throw new Error('503');
      },
    };
    expect((await indexDelivery(deps, inbox.deliveryId)).attention).toBe(true);
    deps.blobs = blobs;
    await indexDelivery(deps, inbox.deliveryId);
    await indexDelivery(deps, work.deliveryId);
    expect((await listed()).map((m) => [m.subject, m.seen, m.labels])).toEqual([
      ['two folders', true, ['inbox', 'Work']],
    ]);
  });
});
