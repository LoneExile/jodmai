import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Inbound } from '@jodmai/providers/types';
import type { KyselyPlugin } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deeplyNested } from '../../../../test/corpus/large.ts';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { importMail } from '../../src/cli/import.ts';
import { createDb } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import { acceptInbound } from '../../src/ingest/accept.ts';
import { type IndexDeps, indexDelivery } from '../../src/ingest/index-message.ts';
import { runIndexer } from '../../src/ingest/runner.ts';
import { addAddress } from '../../src/mail/addresses.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { testDatabase } from '../database.ts';

let deps: IndexDeps;
let drop: () => Promise<void>;
let directory: string;
let owner: string;
let logged: string[];

beforeEach(async () => {
  const database = await testDatabase();
  drop = database.drop;
  const db = createDb(database.url);
  await migrate(db);
  directory = await mkdtemp(join(tmpdir(), 'index-'));
  logged = [];
  const log = { info: (m: string) => logged.push(m), error: (m: string) => logged.push(m) };
  deps = {
    db,
    blobs: fsBlobStore(join(directory, 'data')),
    reader: createMailReader(),
    log,
    trustedAuthServId: 'mx.example',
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
  await deps.reader.close();
  await deps.db.destroy();
  await drop();
  await rm(directory, { recursive: true, force: true });
});

const source = (headers: Record<string, string>, body = 'Hello.') =>
  `${Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join('\r\n')}\r\n\r\n${body}\r\n`;
const from = (who: string, subject = 'Lunch', more: Record<string, string> = {}, body?: string) =>
  source(
    {
      'Authentication-Results': `mx.example; dmarc=pass header.from=${who.split('@')[1]}`,
      From: who,
      To: 'me@example.org',
      Subject: subject,
      'Message-ID': `<${subject}.${who}>`,
      Date: 'Tue, 01 Dec 2026 09:00:00 +0700',
      ...more,
    },
    body,
  );

let keys = 0;
const offer = async (text: string, envelopeTo = 'me@example.org') => {
  const message: Inbound = {
    key: `${++keys}.eml`,
    from: 'bounce@example.com',
    to: envelopeTo,
    receivedAt: new Date(Date.UTC(2026, 11, 2, 0, keys)),
    raw: async () => new TextEncoder().encode(text),
  };
  return (await acceptInbound(deps, owner, message)).deliveryId;
};
const arrive = async (text: string, envelopeTo?: string) =>
  indexDelivery(deps, await offer(text, envelopeTo));

const messages = () => deps.db.selectFrom('messages').selectAll().orderBy('received_at').execute();
const labelsOf = async (subject: string) =>
  (
    await deps.db
      .selectFrom('messages')
      .innerJoin('message_labels', 'message_labels.message_id', 'messages.id')
      .innerJoin('labels', 'labels.id', 'label_id')
      .select(['labels.name', 'labels.system'])
      .where('subject', '=', subject)
      .orderBy('labels.name')
      .execute()
  ).map((label) => label.system ?? `own:${label.name}`);
const known = async () =>
  (
    await deps.db
      .selectFrom('people')
      .innerJoin('person_addresses', 'person_id', 'people.id')
      .select('address_key')
      .where('known', '=', true)
      .orderBy('address_key')
      .execute()
  ).map((row) => row.address_key);

describe('indexDelivery', () => {
  it('makes an unread message in the inbox, with its people, parts and a change', async () => {
    const { messageId } = await arrive(from('ann@example.com'));
    const [message] = await messages();
    expect(message).toMatchObject({
      id: messageId,
      direction: 'in',
      seen: false,
      verified: true,
      newcomer: false,
      preview: 'Hello.',
    });
    expect(await labelsOf('Lunch')).toEqual(['inbox']);
    const people = await deps.db.selectFrom('person_addresses').select('address_key').execute();
    expect(people.map((p) => p.address_key)).toEqual(['ann@example.com']);
    const changes = await deps.db.selectFrom('changes').selectAll().execute();
    expect(changes).toMatchObject([{ kind: 'message', ref: messageId }]);
    expect(Number(message?.created_seq)).toBe(Number(changes[0]?.seq));
  });

  it('threads a reply with what it answers', async () => {
    await arrive(from('ann@example.com'));
    await arrive(
      from('ann@example.com', 'Re: Lunch', { 'In-Reply-To': '<Lunch.ann@example.com>' }),
    );
    const rows = await messages();
    expect(new Set(rows.map((row) => row.thread_id)).size).toBe(1);
    expect(rows[1]?.parent_id).toBe(rows[0]?.id);
  });

  it('keeps one message for copies to two addresses, and adds the address delivered to', async () => {
    const text = from('ann@example.com');
    const first = await arrive(text);
    const second = await arrive(`Received: by b.example\r\n${text}`, 'shop@example.org');
    expect(second.messageId).toBe(first.messageId);
    expect(await messages()).toHaveLength(1);
    const deliveries = await deps.db.selectFrom('deliveries').select('message_ref').execute();
    expect(deliveries.map((d) => d.message_ref)).toEqual([first.messageId, first.messageId]);
    const addresses = await deps.db.selectFrom('addresses').select(['address', 'kind']).execute();
    expect(addresses).toContainEqual({ address: 'shop@example.org', kind: 'alias' });
    // A plus tag is the same mailbox.
    await arrive(from('bo@example.com'), 'me+news@example.org');
    expect(await deps.db.selectFrom('addresses').selectAll().execute()).toHaveLength(2);
  });

  it('makes one message when two indexers take one delivery', async () => {
    const id = await offer(from('ann@example.com'));
    const [a, b] = await Promise.all([indexDelivery(deps, id), indexDelivery(deps, id)]);
    expect(a.messageId).toBe(b.messageId);
    expect(await messages()).toHaveLength(1);
  });

  it('lists what cannot be read, with its bytes to download', async () => {
    const raw = deeplyNested(200);
    await arrive(new TextDecoder().decode(raw));
    const [message] = await messages();
    expect(message).toMatchObject({ unreadable: true, derived: 'attention', body_text: '' });
    expect(message?.derived_error).toBeTruthy();
    expect(await deps.blobs.get(message?.blob ?? '')).toHaveLength(raw.length);
    const delivery = await deps.db.selectFrom('deliveries').selectAll().executeTakeFirstOrThrow();
    expect(delivery).toMatchObject({ state: 'indexed', message_ref: message?.id });
  });

  it('counts a message as received when it arrived, whatever its date says', async () => {
    await arrive(from('ann@example.com', 'Later', { Date: '1 Jan 2035 00:00:00 +0000' }));
    const [message] = await messages();
    expect(message?.date_text).toBe('1 Jan 2035 00:00:00 +0000');
    expect(message?.sent_at).toEqual(message?.received_at);
    expect(message?.received_at.getUTCFullYear()).toBe(2026);
  });
});

describe('importMail', () => {
  const put = async (path: string, ...texts: string[]) => {
    await mkdir(join(directory, 'mail', path, '..'), { recursive: true });
    const content = texts
      .map((text) => `From x@example.com Tue Nov  3 09:00:00 2026\n${text.replaceAll('\r', '')}\n`)
      .join('');
    await writeFile(join(directory, 'mail', path), content);
  };
  const run = (options: { label?: string; sent?: boolean } = {}) =>
    importMail(deps, owner, join(directory, 'mail'), options);
  const sent = source({
    From: 'old@example.com',
    To: 'bo@example.com',
    Subject: 'Sent long ago',
    'Message-ID': '<s@old>',
  });

  it('files each folder’s mail, read and silent, and once however often it runs', async () => {
    await addAddress(deps.db, owner, 'old@example.com', true);
    await put('Inbox', from('ann@example.com', 'In the inbox'));
    await put('Sent', sent);
    await put('Trips', from('cy@example.com', 'Filed'));
    await put('Spam', from('z@example.com', 'Junk'));
    expect(await run()).toBe(0);
    expect(await run()).toBe(0);
    const rows = await messages();
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.seen && row.imported)).toBe(true);
    // What was kept as junk is not vouched for by the header it came with.
    expect(rows.filter((row) => !row.verified).map((row) => row.subject)).toEqual(['Junk']);
    expect(rows.find((row) => row.subject === 'Sent long ago')?.direction).toBe('out');
    expect(await labelsOf('In the inbox')).toEqual(['inbox']);
    expect(await labelsOf('Sent long ago')).toEqual([]);
    expect(await labelsOf('Filed')).toEqual(['own:Trips']);
    expect(await labelsOf('Junk')).toEqual(['junk']);
    expect(await known()).toEqual(['bo@example.com']);
    expect(logged.at(-1)).toContain('already');
  });

  it('leaves out sent mail from an address that is not the owner’s, and takes it later', async () => {
    await put('Sent', sent);
    expect(await run()).toBe(1);
    expect(await messages()).toEqual([]);
    expect(logged.join('\n')).toContain('old@example.com');
    await addAddress(deps.db, owner, 'old@example.com', true);
    expect(await run()).toBe(0);
    expect((await messages()).map((row) => row.direction)).toEqual(['out']);
  });

  it('joins the owner’s genuine self-send to the sent message, not a stranger’s copy', async () => {
    await put(
      'Sent',
      source({
        From: 'me@example.org',
        To: 'bo@example.com',
        Subject: 'Mine',
        'Message-ID': '<m@me>',
      }),
    );
    expect(await run()).toBe(0);
    await arrive(from('eve@evil.example', 'Copy', { 'Message-ID': '<m@me>' }));
    expect(await messages()).toHaveLength(2);
    const own = from('me@example.org', 'Mine', { 'Message-ID': '<m@me>', 'List-Id': 'x' });
    const attached = await arrive(own);
    expect(await messages()).toHaveLength(2);
    const [mine] = await deps.db
      .selectFrom('messages')
      .selectAll()
      .where('id', '=', attached.messageId as string)
      .execute();
    expect(mine).toMatchObject({ subject: 'Mine', direction: 'out', seen: false });
    expect(await labelsOf('Mine')).toEqual(['inbox']);
  });
});

/** A database that throws at the `n`th query asked of it, once. */
function failingAt(n: number) {
  let asked = 0;
  const plugin: KyselyPlugin = {
    transformQuery: ({ node }) => {
      if (++asked === n) throw new Error('injected');
      return node;
    },
    transformResult: async ({ result }) => result,
  };
  return { db: deps.db.withPlugin(plugin), fired: () => asked >= n };
}

describe('a delivery something goes wrong with', () => {
  /** A reply with a file, from someone new, to an address not yet listed: every step runs. */
  const reply = (n: number) =>
    offer(
      source(
        {
          'Authentication-Results': 'mx.example; dmarc=pass header.from=example.com',
          From: `New <new${n}@example.com>`,
          To: `me@example.org, ann@example.com`,
          Subject: `Re: Lunch`,
          'Message-ID': `<reply${n}@example.com>`,
          'In-Reply-To': '<Lunch.ann@example.com>',
          'Content-Type': 'multipart/mixed; boundary="b"',
        },
        '--b\r\n\r\nYes.\r\n--b\r\nContent-Disposition: attachment; filename="a.txt"\r\n\r\nx\r\n--b--',
      ),
      `new-alias${n}@example.org`,
    );

  /** The message is in the inbox and its bytes can be had, whatever its state. */
  async function listed(deliveryId: string) {
    const delivery = await deps.db
      .selectFrom('deliveries')
      .selectAll()
      .where('id', '=', deliveryId)
      .executeTakeFirstOrThrow();
    const message = await deps.db
      .selectFrom('messages')
      .innerJoin('message_labels', 'message_labels.message_id', 'messages.id')
      .innerJoin('labels', 'labels.id', 'label_id')
      .select(['messages.id', 'blob', 'derived', 'subject', 'body_text'])
      .where('messages.id', '=', delivery.message_ref)
      .where('labels.system', '=', 'inbox')
      .executeTakeFirstOrThrow();
    expect((await deps.blobs.get(message.blob)).length).toBeGreaterThan(0);
    return { delivery, message };
  }

  it('is listed whichever step throws, and whole on the next try', async () => {
    await arrive(from('ann@example.com'));
    let faults = 0;
    for (let n = 1; ; n++) {
      const id = await reply(n);
      const failing = failingAt(n);
      const result = await indexDelivery({ ...deps, db: failing.db }, id);
      if (!failing.fired()) break;
      faults++;
      const { delivery, message } = await listed(id);
      // Either applying failed, or it was done and only the look back at it failed.
      expect(delivery.state === 'attention', `query ${n}`).toBe(result.attention);
      expect(message.derived, `query ${n}`).toBe(result.attention ? 'attention' : 'done');
      await deps.db
        .updateTable('messages')
        .set({ seen: true })
        .where('id', '=', message.id)
        .execute();

      expect(await indexDelivery(deps, id), `retry after query ${n}`).toMatchObject({
        attention: false,
      });
      const after = await listed(id);
      expect(after.message).toMatchObject({ derived: 'done', body_text: 'Yes.' });
      const stored = await deps.db
        .selectFrom('messages')
        .selectAll()
        .where('blob', '=', message.blob)
        .execute();
      expect(stored, `one message after query ${n}`).toHaveLength(1);
      expect(stored[0]?.seen).toBe(true);
    }
    // Reading, people, labels, threading and the rows themselves: well over twenty queries.
    expect(faults).toBeGreaterThan(20);
  }, 120_000);

  const broken = (): never => {
    throw new TypeError('injected');
  };

  it.each<[string, () => Partial<IndexDeps>]>([
    ['reading the bytes', () => ({ blobs: { ...deps.blobs, get: async () => broken() } })],
    ['parsing', () => ({ reader: { ...deps.reader, parse: async () => broken() } })],
    [
      'parsing and reading the headers',
      () => ({
        reader: { ...deps.reader, parse: async () => broken(), headers: async () => broken() },
      }),
    ],
    [
      'preparing the rows',
      () => ({
        reader: {
          ...deps.reader,
          parse: async (raw: Uint8Array) => ({
            ...(await deps.reader.parse(raw)),
            to: null as never,
          }),
        },
      }),
    ],
  ])('is listed when %s throws', async (_step, change) => {
    const id = await offer(from('ann@example.com'));
    const changed = change();
    const result = await indexDelivery({ ...deps, ...changed }, id);
    expect(result.attention || result.unreadable).toBe(true);
    if (changed.blobs) {
      const delivery = await deps.db
        .selectFrom('deliveries')
        .select(['state', 'message_ref'])
        .executeTakeFirstOrThrow();
      expect(delivery).toMatchObject({ state: 'attention', message_ref: result.messageId });
      expect(await messages()).toHaveLength(1);
    } else {
      await listed(id);
    }
  });

  it('is tried again when the server starts', async () => {
    const id = await offer(from('ann@example.com'));
    const noParse = { ...deps.reader, parse: async () => broken() };
    await indexDelivery({ ...deps, reader: noParse }, id);
    const stop = new AbortController();
    const running = runIndexer(deps, stop.signal, { idleMs: 20, pauses: [20, 40] });
    await expect.poll(async () => (await listed(id)).message.body_text).toContain('Hello.');
    stop.abort();
    await running;
    expect(await messages()).toHaveLength(1);
  });
});

describe('ids and folders', () => {
  it('keeps a mail whose ids are too long or not ASCII, and joins who cites it', async () => {
    const long = `<${'ก'.repeat(990)}@example.com>`;
    await arrive(from('ann@example.com', 'Lunch', { 'Message-ID': long }));
    await arrive(from('bo@example.com', 'Re: Lunch', { 'In-Reply-To': long, References: long }));
    const [first, second] = await messages();
    expect(first?.message_id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(second).toMatchObject({ thread_id: first?.thread_id, derived: 'done' });
  });

  it('does not trust mail for having been imported from a junk folder', async () => {
    const path = join(directory, 'mail');
    await mkdir(join(path, 'Junk'), { recursive: true });
    await writeFile(join(path, 'Junk', '1.eml'), 'From: bo@example.com\r\n\r\nWin.\r\n');
    await writeFile(join(path, '2.eml'), 'From: ann@example.com\r\n\r\nHi.\r\n');
    await importMail(deps, owner, path, {});
    const rows = await deps.db
      .selectFrom('messages')
      .select(['from_key', 'verified'])
      .orderBy('from_key')
      .execute();
    expect(rows).toEqual([
      { from_key: 'ann@example.com', verified: true },
      { from_key: 'bo@example.com', verified: false },
    ]);
  });

  it('puts mails of one conversation indexed at the same time into one thread', async () => {
    for (let round = 0; round < 8; round++) {
      const first = await offer(from('ann@example.com', `T${round}`));
      const second = await offer(
        from('bo@example.com', `Re: T${round}`, { 'In-Reply-To': `<T${round}.ann@example.com>` }),
      );
      await Promise.all([indexDelivery(deps, second), indexDelivery(deps, first)]);
    }
    const threads = await deps.db.selectFrom('messages').select('thread_id').distinct().execute();
    expect(threads).toHaveLength(8);
  }, 60_000);
});

describe('runIndexer', () => {
  it('indexes what is pending, in order, past a delivery it cannot do', async () => {
    const broken = await offer(from('ann@example.com', 'Broken'));
    await offer(from('bo@example.com', 'Fine'));
    const row = await deps.db
      .selectFrom('deliveries')
      .select('blob')
      .where('id', '=', broken)
      .executeTakeFirstOrThrow();
    await deps.blobs.delete(row.blob);
    const stop = new AbortController();
    const running = runIndexer(deps, stop.signal, { idleMs: 20, pauses: [20, 40] });
    // The one whose bytes are gone is still listed.
    await expect.poll(async () => (await messages()).map((m) => m.subject)).toEqual(['', 'Fine']);
    stop.abort();
    await running;
    expect(logged.some((line) => line.includes(broken))).toBe(true);
    const states = await deps.db.selectFrom('deliveries').select('state').execute();
    expect(states.map((s) => s.state).sort()).toEqual(['attention', 'indexed']);
  });

  it('tries what keeps failing daily once it has for a day, and again at every start', async () => {
    const old = await offer(from('ann@example.com', 'Old'));
    const fresh = await offer(from('bo@example.com', 'Fresh'));
    const blobOf = async (id: string) =>
      (
        await deps.db
          .selectFrom('deliveries')
          .select('blob')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).blob;
    const reads = new Map<string, number>();
    const away = {
      ...deps,
      blobs: {
        ...deps.blobs,
        get: async (sha256: string): Promise<Uint8Array> => {
          reads.set(sha256, (reads.get(sha256) ?? 0) + 1);
          throw new Error('away');
        },
      },
    };
    const [oldBlob, freshBlob] = [await blobOf(old), await blobOf(fresh)];
    // The fresh one is the clock: retried again and again while the old one rests.
    const runUntilFreshWasRead = async (times: number) => {
      reads.clear();
      const stop = new AbortController();
      const running = runIndexer(away, stop.signal, { idleMs: 5, pauses: [5] });
      await expect.poll(() => reads.get(freshBlob) ?? 0).toBeGreaterThanOrEqual(times);
      stop.abort();
      await running;
    };
    // Both failing for less than a day: both again and again.
    await runUntilFreshWasRead(4);
    expect(reads.get(oldBlob)).toBeGreaterThan(2);

    const longAgo = { failing_since: new Date(Date.now() - 2 * 86_400_000) };
    await deps.db.updateTable('deliveries').set(longAgo).where('id', '=', old).execute();
    await deps.db.updateTable('messages').set(longAgo).where('blob', '=', oldBlob).execute();
    for (let start = 0; start < 2; start++) {
      await runUntilFreshWasRead(4);
      // Once for the delivery and once for its message.
      expect(reads.get(oldBlob)).toBe(2);
    }
    // Still listed, and still waiting for its turn.
    expect(await messages()).toHaveLength(2);
    expect(await deps.db.selectFrom('deliveries').select('state').execute()).toEqual([
      { state: 'attention' },
      { state: 'attention' },
    ]);
  });
});
