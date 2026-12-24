/** What the owner does to mail, what he is told of changes, and what is dropped for good. */
import type { Listed } from '@jodmai/core/api';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.ts';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { lockOwner } from '../../src/ingest/derived.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { act } from '../../src/mail/actions.ts';
import { sweepBlobs } from '../../src/mail/sweep.ts';
import { type Browser, type Harness, harness, jsonOf, ORIGIN } from '../auth/app.ts';

const DAY = 24 * 60 * 60_000;

let server: Harness;
let browser: Browser;
let owner: string;
let keys = 0;
/** Streams a test opened, ended whether or not it got that far. */
const streams: AbortController[] = [];

beforeEach(async () => {
  server = await harness();
  browser = server.browser();
  await browser.claim('Arin Example');
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  await browser.post('/api/addresses', { address: 'me@example.org' });
});

afterEach(async () => {
  for (const stream of streams.splice(0)) stream.abort();
  await server.close();
});

const mail = (subject: string, more: string[] = [], from = 'bo@example.com') =>
  [
    `From: ${from}`,
    'To: me@example.org',
    `Subject: ${subject}`,
    `Message-ID: <${subject.replaceAll(' ', '.')}@example.com>`,
    ...more,
    '',
    'Hello.',
    '',
  ].join('\r\n');

async function arrive(text: string) {
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    key: `${++keys}.eml`,
    from: 'bounce@example.com',
    to: 'me@example.org',
    receivedAt: new Date(Date.UTC(2026, 10, 1, 0, keys)),
    raw: async () => new TextEncoder().encode(text),
  });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

async function imported(text: string, folder: string) {
  const { deliveryId } = await acceptImport(
    server.deps,
    owner,
    new TextEncoder().encode(text),
    { folder, fromSent: folder === 'Sent' },
    new Date(Date.UTC(2026, 10, 1, 0, ++keys)),
  );
  return (await indexDelivery(server.deps, deliveryId)).messageId;
}

const get = async <T>(path: string) => jsonOf<T>(await browser.request(path));
const page = (folder: string) =>
  get<{ items: Listed[]; seq: number }>(`/api/threads?folder=${folder}`);
const subjects = async (folder: string) => (await page(folder)).items.map((item) => item.subject);
const seen = async () => (await page('inbox')).seq;

type Done = { changed: string[]; seq: number };
async function doing(action: string, target: object, more: object = {}) {
  const response = await browser.post('/api/actions', {
    action,
    target,
    upTo: await seen(),
    ...more,
  });
  return { status: response.status, ...(await jsonOf<Done>(response)) };
}

const threadOf = async (messageId: string) =>
  (
    await server.db
      .selectFrom('messages')
      .select('thread_id')
      .where('id', '=', messageId)
      .executeTakeFirstOrThrow()
  ).thread_id;

const state = (messageId: string) =>
  server.db
    .selectFrom('messages')
    .select(['seen', 'starred'])
    .where('id', '=', messageId)
    .executeTakeFirstOrThrow();

const labels = async (messageId: string) =>
  (
    await server.db
      .selectFrom('message_labels')
      .innerJoin('labels', 'labels.id', 'message_labels.label_id')
      .select(['labels.system', 'labels.name'])
      .where('message_id', '=', messageId)
      .orderBy('labels.name')
      .execute()
  ).map((label) => label.system ?? label.name);

/** A friend's mail, the owner's answer to it, and the friend's answer to that. */
async function conversation() {
  const first = await arrive(mail('plans'));
  const own = (await imported(
    mail('Re: plans', ['In-Reply-To: <plans@example.com>'], 'me@example.org').replace(
      'To: me@example.org',
      'To: bo@example.com',
    ),
    'Sent',
  )) as string;
  const last = await arrive(mail('Re: plans again', ['In-Reply-To: <Re:.plans@example.com>']));
  const thread = await threadOf(first);
  expect([await threadOf(own), await threadOf(last)]).toEqual([thread, thread]);
  return { first, own, last, thread };
}

describe('actions', () => {
  it('never touch mail that came after the change the page had seen', async () => {
    const first = await arrive(mail('plans'));
    const upTo = await seen();
    const later = await arrive(mail('Re: plans', ['In-Reply-To: <plans@example.com>']));
    const response = await browser.post('/api/actions', {
      action: 'archive',
      target: { threadId: await threadOf(first) },
      upTo,
    });
    expect((await jsonOf<Done>(response)).changed).toEqual([first]);
    expect(await labels(first)).toEqual([]);
    expect(await labels(later)).toEqual(['inbox']);
    expect(await subjects('inbox')).toEqual(['Re: plans']);
  });

  it('bin and restore a conversation, his own mail staying out of the inbox', async () => {
    const { first, own, last, thread } = await conversation();
    expect((await doing('trash', { threadId: thread })).changed.toSorted()).toEqual(
      [first, own, last].toSorted(),
    );
    expect(await subjects('inbox')).toEqual([]);
    expect(await subjects('sent')).toEqual([]);
    expect(await subjects('trash')).toEqual(['Re: plans again']);
    await doing('inbox', { threadId: thread });
    expect(await subjects('trash')).toEqual([]);
    expect(await labels(first)).toEqual(['inbox']);
    expect(await labels(own)).toEqual([]);
  });

  it('mark junk only what came from others, and only notJunk undoes it', async () => {
    const { first, own, last, thread } = await conversation();
    await doing('junk', { threadId: thread });
    expect([await labels(first), await labels(own), await labels(last)]).toEqual([
      ['junk'],
      [],
      ['junk'],
    ]);
    await doing('inbox', { threadId: thread });
    expect(await labels(first)).toEqual(['junk']);
    await doing('notJunk', { threadId: thread });
    expect([await labels(first), await labels(last)]).toEqual([['inbox'], ['inbox']]);
  });

  it('mark a conversation unread and starred by its latest mail', async () => {
    const { first, last, thread } = await conversation();
    await doing('read', { threadId: thread });
    await doing('unread', { threadId: thread });
    await doing('star', { threadId: thread });
    expect([await state(first), await state(last)]).toEqual([
      { seen: true, starred: false },
      { seen: false, starred: true },
    ]);
    expect((await doing('star', { messageIds: [last] })).changed).toEqual([]);
    await doing('unstar', { threadId: thread });
    expect((await state(last)).starred).toBe(false);
  });

  it('clear the newsletters at once, and nothing else', async () => {
    const news = await arrive(mail('offers', ['List-Unsubscribe: <mailto:x@example.com>']));
    const friend = await arrive(mail('lunch'));
    expect((await doing('archive', { lane: 'updates' })).changed).toEqual([news]);
    expect(await labels(friend)).toEqual(['inbox']);
  });

  it('refuse what is not sound, and another account’s label', async () => {
    const message = await arrive(mail('plans'));
    const target = { messageIds: [message] };
    const other = await server.db
      .insertInto('users')
      .values({ name: 'Cy', role: 'member' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const theirs = await server.db
      .insertInto('labels')
      .values({ owner_id: other.id, name: 'theirs', color: null, system: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const body of [
      { action: 'archive', target },
      { action: 'archive', target, upTo: -1 },
      { action: 'eat', target, upTo: 1 },
      { action: 'label', target, upTo: 1 },
      { action: 'archive', target, labelId: theirs.id, upTo: 1 },
      { action: 'archive', target: { messageIds: ['x'] }, upTo: 1 },
      { action: 'archive', target: { threadId: message, lane: 'updates' }, upTo: 1 },
      { action: 'archive', target: {}, upTo: 1 },
    ]) {
      const response = await browser.post('/api/actions', body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect((await doing('label', target, { labelId: theirs.id })).status).toBe(404);
    expect(await labels(message)).toEqual(['inbox']);
  });

  it('wait for whoever is writing the change log, so numbers appear in order', async () => {
    const message = await arrive(mail('plans'));
    const upTo = await seen();
    let finished = false;
    let acting: Promise<unknown> = Promise.resolve();
    await server.db.transaction().execute(async (trx) => {
      await lockOwner(trx, owner);
      acting = act(server.db, owner, {
        target: { messageIds: [message] },
        action: 'star',
        upTo,
      }).then(() => {
        finished = true;
      });
      await sql`select pg_sleep(0.3)`.execute(trx);
      expect(finished).toBe(false);
    });
    await acting;
    expect(finished).toBe(true);
  });
});

describe('labels', () => {
  it('are made, put on mail and removed, each a change the page is told of', async () => {
    const message = await arrive(mail('plans'));
    const made = await jsonOf<{ id: string }>(
      await browser.post('/api/labels', { name: ' Trip ' }),
    );
    expect((await browser.post('/api/labels', { name: 'Trip' })).status).toBe(409);
    expect((await browser.post('/api/labels', { name: 'two\nlines' })).status).toBe(400);
    expect(await get('/api/labels')).toEqual([{ id: made.id, name: 'Trip', color: null }]);
    await doing('label', { messageIds: [message] }, { labelId: made.id });
    expect(await labels(message)).toEqual(['inbox', 'Trip']);
    const before = await seen();
    expect((await browser.request(`/api/labels/${made.id}`, { method: 'DELETE' })).status).toBe(
      204,
    );
    expect(await labels(message)).toEqual(['inbox']);
    expect(await get(`/api/changes?since=${before}`)).toMatchObject({
      reload: false,
      changes: [{ kind: 'message', ref: message }],
    });
  });
});

describe('purge', () => {
  const sweep = (days: number) =>
    sweepBlobs({
      ...server.deps,
      clock: () => new Date(Date.now() + days * DAY),
    });
  const blobOf = async (messageId: string) =>
    (
      await server.db
        .selectFrom('messages')
        .select('blob')
        .where('id', '=', messageId)
        .executeTakeFirstOrThrow()
    ).blob;

  it('takes only what is in the bin, and its bytes go a month later', async () => {
    const message = await arrive(mail('plans'));
    const blob = await blobOf(message);
    expect((await doing('purge', { messageIds: [message] })).changed).toEqual([]);
    await doing('trash', { messageIds: [message] });
    expect((await doing('purge', { messageIds: [message] })).changed).toEqual([message]);
    expect(await subjects('trash')).toEqual([]);
    expect(await server.db.selectFrom('deliveries').select('state').execute()).toEqual([
      { state: 'indexed' },
    ]);
    expect(await sweep(29)).toBe(0);
    expect(await server.deps.blobs.has(blob)).toBe(true);
    expect(await sweep(31)).toBe(1);
    expect(await server.deps.blobs.has(blob)).toBe(false);
    expect(await sweep(40)).toBe(0);
  });

  it('does not let a copy from an import bring the mail back', async () => {
    const message = await arrive(mail('plans'));
    await doing('trash', { messageIds: [message] });
    await doing('purge', { messageIds: [message] });
    await imported(mail('plans'), 'Inbox');
    expect(await subjects('inbox')).toEqual([]);
  });

  const waiting = async (text: string) =>
    (
      await acceptInbound(server.deps, owner, {
        key: `${++keys}.eml`,
        from: 'bounce@example.com',
        to: 'me@example.org',
        receivedAt: new Date(Date.UTC(2026, 10, 1, 0, keys)),
        raw: async () => new TextEncoder().encode(text),
      })
    ).deliveryId;

  it('keeps the bytes a copy still waiting at the time went on to use', async () => {
    const message = await arrive(mail('plans'));
    const blob = await blobOf(message);
    const copy = await waiting(mail('plans'));
    await doing('trash', { messageIds: [message] });
    await doing('purge', { messageIds: [message] });
    await indexDelivery(server.deps, copy);
    expect(await sweep(31)).toBe(0);
    expect(await server.deps.blobs.has(blob)).toBe(true);
  });

  it('is not undone by a later try at taking the mail in', async () => {
    const delivery = await waiting(mail('plans'));
    const { blobs } = server.deps;
    server.deps.blobs = { ...blobs, get: () => Promise.reject(new Error('the disk is away')) };
    // Listed bare, its delivery to be tried again.
    const message = (await indexDelivery(server.deps, delivery)).messageId as string;
    server.deps.blobs = blobs;
    expect(await server.db.selectFrom('deliveries').select('state').execute()).toEqual([
      { state: 'attention' },
    ]);
    await doing('trash', { messageIds: [message] });
    await doing('purge', { messageIds: [message] });
    await indexDelivery(server.deps, delivery);
    expect(await server.db.selectFrom('messages').select('id').execute()).toEqual([]);
  });

  it('writes the bytes again if a sweep took them while the mail was being taken in', async () => {
    let swept = false;
    const { blobs } = server.deps;
    const raced = {
      ...blobs,
      async put(raw: Uint8Array) {
        const put = await blobs.put(raw);
        if (!swept) {
          swept = true;
          await blobs.delete(put.sha256);
        }
        return put;
      },
    };
    server.deps.blobs = raced;
    const message = await arrive(mail('plans'));
    server.deps.blobs = blobs;
    expect(await blobs.has(await blobOf(message))).toBe(true);
  });

  it('keeps the bytes of mail that arrives again before they are dropped', async () => {
    const message = await arrive(mail('plans'));
    const blob = await blobOf(message);
    await doing('trash', { messageIds: [message] });
    await doing('purge', { messageIds: [message] });
    // The same bytes, delivered anew: mail that arrives is never dropped.
    const again = await arrive(mail('plans'));
    expect(again).not.toBeNull();
    expect(await sweep(31)).toBe(0);
    expect(await server.deps.blobs.has(blob)).toBe(true);
  });
});

describe('live updates', () => {
  const stop = () => {
    const stopping = new AbortController();
    streams.push(stopping);
    const app = createApp({
      ...server.deps,
      config: server.config,
      setupCode: null,
      clock: () => server.clock.now,
      stop: stopping.signal,
      events: { lookMs: 10, heartbeatMs: 50 },
    });
    return { stopping, app };
  };

  /** Reads the stream until it has said what matches. */
  function listen(response: Response) {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    let heard = '';
    return {
      async until(wanted: RegExp) {
        while (!wanted.test(heard)) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`the stream ended having said: ${heard}`);
          heard += new TextDecoder().decode(value);
        }
        return heard;
      },
      async ended() {
        while (!(await reader.read()).done);
        return true;
      },
    };
  }

  const open = (app: ReturnType<typeof stop>['app'], last?: number) =>
    app.request(`${ORIGIN}/api/events`, {
      headers: {
        cookie: browser.cookie(),
        ...(last !== undefined && { 'last-event-id': `${last}` }),
      },
    });

  it('tell what was missed and then what happens, until the server stops', async () => {
    const first = await arrive(mail('one'));
    const before = await seen();
    const missed = await arrive(mail('two'));
    const { stopping, app } = stop();
    const response = await open(app, before);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const stream = listen(response);
    const heard = await stream.until(new RegExp(missed));
    expect(heard).not.toContain(first);
    expect(heard).toMatch(new RegExp(`event: change\ndata: .*\nid: ${await seen()}\n`));
    const third = await arrive(mail('three'));
    await stream.until(new RegExp(third));
    await stream.until(/still here/);
    stopping.abort();
    expect(await stream.ended()).toBe(true);
  });

  it('end when the session they were opened with does', async () => {
    const { app } = stop();
    const stream = listen(await open(app));
    await stream.until(/open/);
    await server.db.deleteFrom('sessions').execute();
    expect(await stream.ended()).toBe(true);
  });

  it('are for the signed in alone, and say to reload after a restore', async () => {
    const { app } = stop();
    expect((await app.request(`${ORIGIN}/api/events`)).status).toBe(401);
    await arrive(mail('one'));
    expect(await get(`/api/changes?since=${(await seen()) + 100}`)).toEqual({
      changes: [],
      seq: await seen(),
      reload: true,
    });
  });
});
