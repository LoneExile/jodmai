/** What the owner does to mail, what he is told of changes, and what is dropped for good. */
import type { Listed } from '@jodmai/core/api';
import type { InboundSource } from '@jodmai/providers/types';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resync } from '../../src/cli/resync.ts';
import { createApp } from '../../src/http/app.ts';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { lockOwner } from '../../src/ingest/derived.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { act } from '../../src/mail/actions.ts';
import { listThreads, threadView } from '../../src/mail/queries.ts';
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

/** What the receiving server says of mail whose sender it could check. */
const CHECKED = { spf: 'pass', dkim: 'pass', dmarc: 'pass' } as const;

async function arrive(text: string, auth?: typeof CHECKED) {
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    auth,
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

/** The database, with `then` run after the `nth` query made on it: halfway through a read. */
function meanwhile(nth: number, then: () => Promise<void>) {
  let queries = 0;
  return server.deps.db.withPlugin({
    transformQuery: ({ node }) => node,
    async transformResult({ result }) {
      if (++queries === nth) await then();
      return result;
    },
  });
}

const createdSeq = async (messageId: string) =>
  Number(
    (
      await server.db
        .selectFrom('messages')
        .select('created_seq')
        .where('id', '=', messageId)
        .executeTakeFirstOrThrow()
    ).created_seq,
  );

describe('a read that mail arrives in the middle of', () => {
  // Wherever in the read it arrives, a mail is either in what was read or past its number:
  // an action on what was read cannot reach a mail that nobody was shown.
  it('never numbers a list past a conversation it left out', async () => {
    await arrive(mail('plans'));
    let nth = 1;
    for (; ; nth++) {
      let late = '';
      const db = meanwhile(nth, async () => {
        late = await arrive(mail(`news ${nth}`));
      });
      const list = await listThreads(db, owner, 'inbox', { cursor: null, limit: 100 });
      if (!late) break;
      const thread = await threadOf(late);
      const shown = list.items.some((item) => item.id === thread);
      expect(shown || (await createdSeq(late)) > list.seq, `after query ${nth}`).toBe(true);
    }
    expect(nth).toBeGreaterThan(2);
  });

  it('never numbers a conversation past a mail it left out', async () => {
    const thread = await threadOf(await arrive(mail('plans')));
    let nth = 1;
    for (; ; nth++) {
      let late = '';
      const db = meanwhile(nth, async () => {
        late = await arrive(mail(`Re: plans ${nth}`, ['In-Reply-To: <plans@example.com>']));
      });
      const view = await threadView(db, owner, thread, 'inbox', null);
      if (!late) break;
      const shown = view?.messages.some((message) => message.id === late);
      expect(shown || (await createdSeq(late)) > (view?.seq ?? 0), `after query ${nth}`).toBe(true);
    }
    expect(nth).toBeGreaterThan(2);
  });
});

/** A conversation as named from the inbox. */
const inbox = (threadId: string) => ({ threadId, folder: 'inbox' });

describe('a conversation acted on where it is seen', () => {
  /** A conversation put away, then a new mail in it that lands in the inbox. */
  async function putAway(action: 'junk' | 'trash') {
    const old = await arrive(mail('plans'));
    const thread = await threadOf(old);
    await doing(action, inbox(thread));
    const reply = await arrive(mail('Re: plans', ['In-Reply-To: <plans@example.com>']));
    return { old, reply, thread };
  }

  it.each(['junk', 'trash'] as const)(
    'leaves a new mail alone when the %s view bins or reads it',
    async (action) => {
      const { old, reply, thread } = await putAway(action);
      const there = { threadId: thread, folder: action };
      await doing('read', there);
      expect([await state(old), await state(reply)]).toMatchObject([
        { seen: true },
        { seen: false },
      ]);
      await doing(action === 'junk' ? 'trash' : 'restore', there);
      expect(await labels(reply)).toEqual(['inbox']);
    },
  );

  it.each([
    ['junk', 'trash', 'inbox'],
    ['inbox', 'trash', 'junk'],
    ['inbox', 'junk', 'trash'],
  ] as const)(
    'takes no more on a second press: from %s, %s with %s mail out of sight',
    async (folder, action, other) => {
      // A mail of the view and one it does not show: in Spam the newer one, else the older.
      const old = await arrive(mail('plans'));
      const thread = await threadOf(old);
      if (folder === 'junk') await doing('junk', inbox(thread));
      const reply = await arrive(mail('Re: plans', ['In-Reply-To: <plans@example.com>']));
      if (folder === 'inbox') await doing(other, { messageIds: [old] });
      else expect(await labels(reply)).toEqual([other]);
      const hidden = folder === 'junk' ? reply : old;
      const before = await labels(hidden);
      const upTo = await seen();
      const press = () =>
        browser.post('/api/actions', { action, target: { threadId: thread, folder }, upTo });
      await press();
      await press();
      expect(await labels(hidden)).toEqual(before);
    },
  );

  it('archives and undoes without touching what is in the bin', async () => {
    const { old, reply, thread } = await putAway('trash');
    const done = await doing('archive', inbox(thread));
    expect(done.changed).toEqual([reply]);
    await doing('inbox', { messageIds: done.changed });
    expect([await labels(old), await labels(reply)]).toEqual([['inbox', 'trash'], ['inbox']]);
    await doing('restore', { threadId: thread, folder: 'trash' });
    expect(await labels(old)).toEqual(['inbox']);
  });

  it('takes everything of a conversation that has nothing where it is named', async () => {
    const old = await arrive(mail('plans'));
    await doing('archive', inbox(await threadOf(old)));
    const there = { threadId: await threadOf(old), folder: 'junk' };
    expect((await doing('trash', there)).changed).toEqual([old]);
  });

  it('puts back exactly what it marked as spam, filed or not', async () => {
    const filed = await arrive(mail('plans'));
    const thread = await threadOf(filed);
    await doing('archive', inbox(thread));
    const fresh = await arrive(mail('Re: plans', ['In-Reply-To: <plans@example.com>']));
    const done = await doing('junk', inbox(thread));
    await doing('unjunk', { messageIds: done.changed });
    expect([await labels(filed), await labels(fresh)]).toEqual([[], ['inbox']]);
  });
});

describe('actions', () => {
  it('never touch mail that came after the change the page had seen', async () => {
    const first = await arrive(mail('plans'));
    const upTo = await seen();
    const later = await arrive(mail('Re: plans', ['In-Reply-To: <plans@example.com>']));
    const response = await browser.post('/api/actions', {
      action: 'archive',
      target: { threadId: await threadOf(first), folder: 'inbox' },
      upTo,
    });
    expect((await jsonOf<Done>(response)).changed).toEqual([first]);
    expect(await labels(first)).toEqual([]);
    expect(await labels(later)).toEqual(['inbox']);
    expect(await subjects('inbox')).toEqual(['Re: plans']);
  });

  it('bin and restore a conversation, his own mail staying out of the inbox', async () => {
    const { first, own, last, thread } = await conversation();
    expect((await doing('trash', inbox(thread))).changed.toSorted()).toEqual(
      [first, own, last].toSorted(),
    );
    expect(await subjects('inbox')).toEqual([]);
    expect(await subjects('sent')).toEqual([]);
    expect(await subjects('trash')).toEqual(['Re: plans again']);
    await doing('inbox', { threadId: thread, folder: 'trash' });
    expect(await subjects('trash')).toEqual([]);
    expect(await labels(first)).toEqual(['inbox']);
    expect(await labels(own)).toEqual([]);
  });

  it('restore from the bin to where each was, unlike moving to the inbox', async () => {
    const { first, own, thread } = await conversation();
    await doing('archive', inbox(thread));
    await doing('trash', { threadId: thread, folder: 'archive' });
    await doing('restore', { threadId: thread, folder: 'trash' });
    expect([await labels(first), await labels(own)]).toEqual([[], []]);
    expect(await subjects('archive')).toEqual(['Re: plans again']);
  });

  it('tell a conversation’s page how far it has seen, its labels and its star', async () => {
    const message = await arrive(mail('plans'));
    const made = await jsonOf<{ id: string }>(await browser.post('/api/labels', { name: 'Trip' }));
    const target = { messageIds: [message] };
    await doing('label', target, { labelId: made.id });
    await doing('star', target);
    const view = await get(`/api/threads/${await threadOf(message)}?folder=inbox`);
    expect(view).toMatchObject({ seq: await seen(), labels: [made.id], starred: true });
  });

  it('mark junk only what came from others, and only notJunk undoes it', async () => {
    const { first, own, last, thread } = await conversation();
    await doing('junk', inbox(thread));
    // Junk is shown there and nowhere else, and keeps where it was.
    expect([await labels(first), await labels(own), await labels(last)]).toEqual([
      ['inbox', 'junk'],
      [],
      ['inbox', 'junk'],
    ]);
    expect([await subjects('inbox'), await subjects('junk')]).toEqual([[], ['Re: plans again']]);
    await doing('inbox', { threadId: thread, folder: 'junk' });
    expect(await labels(first)).toEqual(['inbox', 'junk']);
    await doing('notJunk', { threadId: thread, folder: 'junk' });
    expect([await labels(first), await labels(last)]).toEqual([['inbox'], ['inbox']]);
  });

  it('mark a conversation unread and starred by its latest mail', async () => {
    const { first, last, thread } = await conversation();
    await doing('read', inbox(thread));
    await doing('unread', inbox(thread));
    await doing('star', inbox(thread));
    expect([await state(first), await state(last)]).toEqual([
      { seen: true, starred: false },
      { seen: false, starred: true },
    ]);
    expect((await doing('star', { messageIds: [last] })).changed).toEqual([]);
    await doing('unstar', inbox(thread));
    expect((await state(last)).starred).toBe(false);
  });

  it('pass over what is in the bin when marking a conversation by its latest mail', async () => {
    const { first, last, thread } = await conversation();
    await doing('read', inbox(thread));
    await doing('trash', { messageIds: [last] });
    await doing('unread', inbox(thread));
    await doing('star', inbox(thread));
    // The star goes to the owner's answer, the latest that is still there.
    expect([await state(first), await state(last)]).toEqual([
      { seen: false, starred: false },
      { seen: true, starred: false },
    ]);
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
      // A conversation is named with the folder it is seen in, and nothing else is.
      { action: 'archive', target: { threadId: message }, upTo: 1 },
      { action: 'archive', target: { threadId: message, folder: 'attic' }, upTo: 1 },
      { action: 'archive', target: { ...target, folder: 'inbox' }, upTo: 1 },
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

  it('is not undone by a resync once its bytes are gone', async () => {
    const raw = new TextEncoder().encode(mail('plans'));
    const held = {
      key: `${++keys}.eml`,
      from: 'bounce@example.com',
      to: 'me@example.org',
      receivedAt: new Date(Date.UTC(2026, 10, 1, 0, keys)),
      raw: async () => raw,
    };
    const { deliveryId } = await acceptInbound(server.deps, owner, held);
    const message = (await indexDelivery(server.deps, deliveryId)).messageId as string;
    await doing('trash', { messageIds: [message] });
    await doing('purge', { messageIds: [message] });
    expect(await sweep(31)).toBe(1);
    const source = { kept: async () => [{ key: held.key, open: async () => held }] };
    const deps = { ...server.deps, source: source as unknown as InboundSource };
    expect(await resync(deps, owner)).toEqual({ restored: 0, failed: 0 });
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

  /** bo's plans, a stranger who butts in, and what each of them says after bo's is purged. */
  it('takes no mark off, whoever is left at the top of the conversation', async () => {
    const sly = 'sly@example.net';
    const first = await arrive(mail('plans'), CHECKED);
    const intruder = await arrive(mail('Re: plans', ['In-Reply-To: <plans@example.com>'], sly));
    const thread = await threadOf(first);
    const of = async () => {
      const row = await server.db
        .selectFrom('threads')
        .select(['members', 'participant_key', 'subject_norm'])
        .where('id', '=', thread)
        .executeTakeFirstOrThrow();
      return { ...row, members: row.members.toSorted() };
    };
    const before = await of();
    const marked = async (...ids: string[]) =>
      Promise.all(
        ids.map(
          async (id) =>
            await server.db
              .selectFrom('messages')
              .select(['newcomer', 'thread_id'])
              .where('id', '=', id)
              .executeTakeFirstOrThrow(),
        ),
      );
    expect(await marked(intruder)).toEqual([{ newcomer: true, thread_id: thread }]);

    await doing('trash', { messageIds: [first] });
    await doing('purge', { messageIds: [first] });
    const again = await arrive(
      mail('Re: plans still', ['In-Reply-To: <Re:.plans@example.com>'], sly),
      CHECKED,
    );
    const friend = await arrive(
      mail('Re: plans after all', ['In-Reply-To: <Re:.plans.still@example.com>']),
      CHECKED,
    );
    expect(await marked(intruder, again, friend)).toEqual([
      { newcomer: true, thread_id: thread },
      { newcomer: true, thread_id: thread },
      { newcomer: false, thread_id: thread },
    ]);
    expect(await of()).toEqual(before);

    // Once more: what was kept is kept, and the stranger still takes no part.
    await doing('trash', { messageIds: [friend] });
    await doing('purge', { messageIds: [friend] });
    const last = await arrive(
      mail('Re: plans at last', ['In-Reply-To: <Re:.plans.still@example.com>'], sly),
      CHECKED,
    );
    expect(await marked(intruder, again, last)).toEqual(
      Array.from({ length: 3 }, () => ({ newcomer: true, thread_id: thread })),
    );
    expect((await of()).members).not.toContain(sly);
  });

  const placed = (...ids: string[]) =>
    Promise.all(
      ids.map((id) =>
        server.db
          .selectFrom('messages')
          .select(['thread_id as thread', 'newcomer'])
          .where('id', '=', id)
          .executeTakeFirstOrThrow(),
      ),
    );

  const sly = 'sly@example.net';

  it('keeps the id of purged mail from anybody else, so that nobody takes its place', async () => {
    const first = await arrive(mail('plans'), CHECKED);
    const intruder = await arrive(
      mail(
        'Re: plans',
        ['References: <ghost@example.com>', 'In-Reply-To: <plans@example.com>'],
        sly,
      ),
      CHECKED,
    );
    const friend = await arrive(
      mail('Re: plans after all', ['In-Reply-To: <Re:.plans@example.com>']),
      CHECKED,
    );
    const before = await placed(intruder, friend);
    await doing('trash', { messageIds: [first] });
    await doing('purge', { messageIds: [first] });

    // A follow-up to the purged mail, the stranger in copy; then his mail under its id, and
    // one under an older id that his own reply cited.
    const followUp = await arrive(
      mail('Re: plans once more', ['In-Reply-To: <plans@example.com>', `Cc: ${sly}`]),
      CHECKED,
    );
    const alone = await placed(followUp);
    const claim = await arrive(mail('plans', [], sly), CHECKED);
    const older = await arrive(mail('ghost', [], sly), CHECKED);
    expect(await placed(intruder, friend, followUp)).toEqual([...before, ...alone]);
    for (const { thread } of await placed(claim, older)) {
      expect([before[0]?.thread, alone[0]?.thread]).not.toContain(thread);
    }

    // The friend's own mail, arriving again, may be answered to as before.
    const again = await arrive(mail('plans'), CHECKED);
    const answer = await arrive(
      mail('Re: plans answered', ['In-Reply-To: <plans@example.com>']),
      CHECKED,
    );
    const [one, two] = await placed(again, answer);
    expect(two?.thread).toBe(one?.thread);
  });

  it('gives nothing new to a claim of the id that was made before the purge', async () => {
    const first = await arrive(mail('plans'), CHECKED);
    const claim = await arrive(mail('plans', [], sly), CHECKED);
    await doing('trash', { messageIds: [first] });
    await doing('purge', { messageIds: [first] });
    const followUp = await arrive(
      mail('Re: plans once more', ['In-Reply-To: <plans@example.com>', `Cc: ${sly}`]),
      CHECKED,
    );
    const [one, two] = await placed(claim, followUp);
    expect(two?.thread).not.toBe(one?.thread);
  });

  it('leaves a friend unmarked when a stranger copies the id of what was purged', async () => {
    const first = await arrive(mail('plans'), CHECKED);
    const toAll = await arrive(
      mail('Re: plans', ['In-Reply-To: <plans@example.com>', `Cc: ${sly}`]),
      CHECKED,
    );
    const before = await placed(toAll);
    await doing('trash', { messageIds: [first] });
    await doing('purge', { messageIds: [first] });
    const claim = await arrive(mail('plans', [], sly), CHECKED);
    expect(await placed(toAll)).toEqual(before);
    expect((await placed(claim))[0]?.thread).not.toBe(before[0]?.thread);
  });

  it('puts the conversation back where its remaining mail has it', async () => {
    const { first, own, last, thread } = await conversation();
    await doing('trash', { messageIds: [own, last] });
    await doing('purge', { messageIds: [own, last] });
    const at = await server.db
      .selectFrom('messages')
      .select('received_at')
      .where('id', '=', first)
      .executeTakeFirstOrThrow();
    expect(
      await server.db
        .selectFrom('threads')
        .select('last_at')
        .where('id', '=', thread)
        .executeTakeFirstOrThrow(),
    ).toEqual({ last_at: at.received_at });
    await doing('trash', { messageIds: [first] });
    await doing('purge', { messageIds: [first] });
    expect(await server.db.selectFrom('threads').select('id').execute()).toEqual([]);
  });

  it('goes on past a file it cannot drop, and drops it the next time', async () => {
    const both = [await arrive(mail('one')), await arrive(mail('two'))];
    await doing('trash', { messageIds: both });
    await doing('purge', { messageIds: both });
    const { blobs } = server.deps;
    let failed = false;
    server.deps.blobs = {
      ...blobs,
      delete(sha256: string) {
        if (failed) return blobs.delete(sha256);
        failed = true;
        return Promise.reject(new Error('the disk is away'));
      },
    };
    expect(await sweep(31)).toBe(1);
    server.deps.blobs = blobs;
    expect(await sweep(31)).toBe(1);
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
  const stop = (heartbeatMs = 50) => {
    const stopping = new AbortController();
    streams.push(stopping);
    const app = createApp({
      ...server.deps,
      config: server.config,
      setupCode: null,
      clock: () => server.clock.now,
      stop: stopping.signal,
      events: { lookMs: 10, heartbeatMs },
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
      /** Reads to the end; returns all the stream ever said. */
      async ended() {
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
          heard += new TextDecoder().decode(next.value);
        }
        return heard;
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
    await stream.ended();
  });

  it('end when the session they were opened with does', async () => {
    const { app } = stop();
    const stream = listen(await open(app));
    await stream.until(/open/);
    await server.db.deleteFrom('sessions').execute();
    await stream.ended();
  });

  it('say nothing more once the session is gone, however much happens', async () => {
    // No heartbeat in the time of this test: the news itself is what has to ask.
    const { app } = stop(600_000);
    const stream = listen(await open(app));
    await stream.until(/open/);
    await server.db.deleteFrom('sessions').execute();
    const later = await arrive(mail('one'));
    expect(await stream.ended()).not.toContain(later);
  });

  it('renew no session by staying open, which only an answer with its cookie may', async () => {
    const { app } = stop();
    const expiry = () =>
      server.db.selectFrom('sessions').select('expires_at').executeTakeFirstOrThrow();
    const stream = listen(await open(app));
    await stream.until(/open/);
    const before = await expiry();
    server.clock.now = new Date(server.clock.now.getTime() + 2 * 60 * 60_000);
    await stream.until(/still here[\s\S]*still here/);
    expect(await expiry()).toEqual(before);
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
