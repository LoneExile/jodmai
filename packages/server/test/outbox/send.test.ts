/** A draft queued, undone, sent, refused, lost: it goes once, or it says that it did not. */
import { randomUUID } from 'node:crypto';
import type { Addr } from '@jodmai/core/types';
import { createFakeProvider, type FakeProvider } from '@jodmai/providers/fake';
import { memoryObjectStore } from '@jodmai/providers/object-store';
import type { ObjectStore, OutboundSender } from '@jodmai/providers/types';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acceptInbound } from '../../src/ingest/accept.ts';
import { lockOwner } from '../../src/ingest/derived.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { act } from '../../src/mail/actions.ts';
import { latestSeq } from '../../src/mail/changes.ts';
import { sweepBlobs } from '../../src/mail/sweep.ts';
import { cancelSend, confirmSend, discardSend, resendSend } from '../../src/outbox/actions.ts';
import { enqueueSend, SendError } from '../../src/outbox/enqueue.ts';
import { sendMarkers } from '../../src/outbox/markers.ts';
import { recoverSending, type SenderDeps, sendNext } from '../../src/outbox/sender.ts';
import { sendDue } from '../../src/push/queue.ts';
import { type Harness, harness } from '../auth/app.ts';

let server: Harness;
let owner: string;
let fake: FakeProvider;
let store: ObjectStore;
let keys = 0;

beforeEach(async () => {
  server = await harness();
  const browser = server.browser();
  await browser.claim();
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  const added = await browser.post('/api/addresses', { address: 'me@example.org' });
  expect(added.status).toBe(201);
  fake = createFakeProvider();
  store = memoryObjectStore();
});
afterEach(async () => {
  await server.close();
});

const sender = (over: Partial<SenderDeps> = {}): SenderDeps => ({
  db: server.db,
  blobs: server.deps.blobs,
  outbound: fake.outbound,
  markers: sendMarkers(store),
  log: server.deps.log,
  clock: () => server.clock.now,
  dailyLimit: 200,
  ...over,
});

const actor = () => ({
  db: server.db,
  markers: sendMarkers(store),
  log: server.deps.log,
  clock: () => server.clock.now,
});

const queuer = () => ({
  db: server.db,
  blobs: server.deps.blobs,
  reader: server.deps.reader,
  clock: () => server.clock.now,
  limits: { bytes: 25 * 1024 * 1024, recipients: 50 },
});

const pass = (seconds: number) => {
  server.clock.now = new Date(server.clock.now.getTime() + seconds * 1000);
};
const HOURS = 3600;

/** A mail from `from`, arrived and indexed; its row's id. */
async function arrived(from = 'ann@example.com', subject = 'Lunch') {
  const raw = `From: ${from}\r\nTo: me@example.org\r\nSubject: ${subject}\r\nMessage-ID: <${randomUUID()}@example.com>\r\nDate: Mon, 30 Nov 2026 10:00:00 +0000\r\n\r\nAre you free?\r\n`;
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    key: `${++keys}.eml`,
    from,
    to: 'me@example.org',
    receivedAt: new Date(server.clock.now.getTime() - 60_000),
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    raw: async () => new TextEncoder().encode(raw),
  });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

type Draft = {
  to?: Addr[];
  cc?: Addr[];
  bcc?: Addr[];
  subject?: string;
  text?: string;
  replyTo?: string;
  from?: string;
};

async function draft(over: Draft = {}) {
  const row = await server.db
    .insertInto('drafts')
    .values({
      owner_id: owner,
      mode: over.replyTo ? 'all' : 'new',
      reply_to: over.replyTo ?? null,
      from_address: over.from ?? 'me@example.org',
      to_list: JSON.stringify(over.to ?? [{ address: 'ann@example.com', name: 'Ann' }]),
      cc_list: JSON.stringify(over.cc ?? []),
      bcc_list: JSON.stringify(over.bcc ?? []),
      subject: over.subject ?? 'Re: Lunch',
      body_text: over.text ?? 'Yes, at noon.',
      body_html: null,
      in_reply_to: null,
    })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow();
  return row;
}

const queue = async (over: Draft = {}) => {
  const made = await draft(over);
  return { draftId: made.id, ...(await enqueueSend(queuer(), owner, made.id, made.version)) };
};

const row = (id: string) =>
  server.db.selectFrom('outbox').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const outgoing = () =>
  server.db.selectFrom('messages').selectAll().where('direction', '=', 'out').execute();
const drafts = () => server.db.selectFrom('drafts').select('id').execute();
const known = async (address: string) =>
  (
    await server.db
      .selectFrom('person_addresses as a')
      .innerJoin('people as p', 'p.id', 'a.person_id')
      .select('p.known')
      .where('a.address_key', '=', address)
      .executeTakeFirst()
  )?.known;
const problems = () =>
  server.db
    .selectFrom('notifications')
    .select(['message_id', 'kind'])
    .where('kind', '=', 'send_problem')
    .execute();
const wire = (n = 0) => new TextDecoder().decode(fake.sent[n]?.mime);

describe('sending', () => {
  it('shows the mail in its conversation at once and sends it after the undo time', async () => {
    const asked = await arrived();
    const { outboxId, messageId, sendAfter, draftId } = await queue({
      replyTo: asked,
      cc: [{ address: 'bo@example.net' }],
      bcc: [{ address: 'dee@example.net' }],
    });
    expect(sendAfter.getTime() - server.clock.now.getTime()).toBe(8_000);
    const thread = await server.db
      .selectFrom('messages')
      .select(['thread_id', 'parent_id'])
      .where('id', '=', messageId)
      .executeTakeFirstOrThrow();
    expect(thread.parent_id).toBe(asked);
    expect(await known('bo@example.net')).toBe(false);

    pass(7);
    expect(await sendNext(sender())).toBe(false);
    expect(fake.sent).toHaveLength(0);
    pass(1);
    expect(await sendNext(sender())).toBe(true);
    expect(await sendNext(sender())).toBe(false);

    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.from).toBe('me@example.org');
    expect(fake.sent[0]?.recipients).toEqual([
      'ann@example.com',
      'bo@example.net',
      'dee@example.net',
    ]);
    expect(wire()).toContain('Yes, at noon.');
    expect(wire()).not.toContain('dee@example.net');
    expect((await row(outboxId)).state).toBe('sent');
    const [sent] = await outgoing();
    expect(sent).toMatchObject({ id: messageId, wire_id: 'fake-1', verified: true, seen: true });
    expect(await drafts()).not.toContainEqual({ id: draftId });
    for (const address of ['ann@example.com', 'bo@example.net', 'dee@example.net']) {
      expect(await known(address)).toBe(true);
    }
    expect(await problems()).toEqual([]);
  });

  it('says so when the provider answers that one of them bounced', async () => {
    const { outboxId, messageId } = await queue({ cc: [{ address: 'bo@example.net' }] });
    pass(8);
    await sendNext(
      sender({
        outbound: {
          send: async () => ({
            kind: 'accepted',
            providerMessageId: 'id@example.org',
            recipients: [
              { address: 'ann@example.com', state: 'delivered' },
              { address: 'bo@example.net', state: 'bounced' },
            ],
          }),
        },
      }),
    );
    expect((await row(outboxId)).state).toBe('sent');
    expect(await problems()).toEqual([{ message_id: messageId, kind: 'send_problem' }]);
  });

  it('keeps the file it will send while it waits', async () => {
    const { outboxId } = await queue();
    const { blob } = await row(outboxId);
    await server.db
      .updateTable('blobs')
      .set({ unused_since: new Date(0) })
      .execute();
    pass(40 * 24 * HOURS);
    await sweepBlobs({
      db: server.db,
      blobs: server.deps.blobs,
      log: server.deps.log,
      clock: () => server.clock.now,
    });
    expect(await server.deps.blobs.has(blob)).toBe(true);
    expect(await sendNext(sender())).toBe(true);
    expect((await row(outboxId)).state).toBe('sent');
  });
});

describe('undo', () => {
  it('stops it: nothing goes, the draft stays, nobody is taken for written to', async () => {
    const asked = await arrived();
    const members = () =>
      server.db.selectFrom('threads').select(['members', 'last_at']).orderBy('id').execute();
    const before = await members();
    const { outboxId, draftId } = await queue({
      replyTo: asked,
      bcc: [{ address: 'dee@example.net' }],
    });
    expect(await cancelSend(actor(), owner, outboxId)).toBe(true);
    expect(await cancelSend(actor(), owner, outboxId)).toBe(false);
    pass(60);
    expect(await sendNext(sender())).toBe(false);
    expect(fake.sent).toHaveLength(0);
    expect((await row(outboxId)).state).toBe('cancelled');
    expect(await outgoing()).toEqual([]);
    expect(await drafts()).toContainEqual({ id: draftId });
    expect(await members()).toEqual(before);
    expect(await known('ann@example.com')).toBe(false);
    expect(await sendMarkers(store).read(outboxId)).toBe('cancelled');
    // The same draft can be sent after all, as a new send.
    const again = await enqueueSend(queuer(), owner, draftId, 1);
    expect(again.outboxId).not.toBe(outboxId);
  });

  it('is too late once the sender has taken the mail', async () => {
    const { outboxId } = await queue();
    pass(8);
    let answer = () => {};
    const slow: OutboundSender = {
      send: async (m) => {
        await new Promise<void>((resolve) => {
          answer = resolve;
          started();
        });
        return fake.outbound.send(m);
      },
    };
    let started = () => {};
    const taken = new Promise<void>((resolve) => {
      started = resolve;
    });
    const sending = sendNext(sender({ outbound: slow }));
    await taken;
    expect(await cancelSend(actor(), owner, outboxId)).toBe(false);
    answer();
    await sending;
    expect((await row(outboxId)).state).toBe('sent');
    expect(fake.sent).toHaveLength(1);
  });

  it('is not undone by another owner', async () => {
    const { outboxId } = await queue();
    expect(await cancelSend(actor(), randomUUID(), outboxId)).toBe(false);
    expect((await row(outboxId)).state).toBe('queued');
  });
});

const waitingForOwner = async () => {
  const { rows } = await sql<{ n: string }>`
    select count(*) as n from pg_locks
      where locktype = 'advisory' and not granted
        and database = (select oid from pg_database where datname = current_database())
  `.execute(server.db);
  return Number(rows[0]?.n);
};

describe('once', () => {
  it('makes one send of a draft, however often Send is pressed', async () => {
    const made = await draft();
    const press = () => enqueueSend(queuer(), owner, made.id, made.version);
    const [first, second] = await Promise.all([press(), press()]);
    expect(second.outboxId).toBe(first.outboxId);
    expect((await press()).outboxId).toBe(first.outboxId);
    expect(await server.db.selectFrom('outbox').select('id').execute()).toHaveLength(1);
    expect(await outgoing()).toHaveLength(1);
    pass(8);
    await sendNext(sender());
    // Sent and its draft gone: a late press still finds what was done.
    expect((await press()).outboxId).toBe(first.outboxId);
    expect(fake.sent).toHaveLength(1);
  });

  it('is sent by one of two senders', async () => {
    await queue();
    pass(8);
    // Both find it due before either can take it: the owner is held until both wait.
    let both: Promise<boolean[]> | undefined;
    await server.db.transaction().execute(async (trx) => {
      await lockOwner(trx, owner);
      both = Promise.all([sendNext(sender()), sendNext(sender())]);
      await expect.poll(() => waitingForOwner()).toBe(2);
    });
    expect((await both)?.filter(Boolean)).toHaveLength(1);
    expect(fake.sent).toHaveLength(1);
  });

  it('is never sent again after the server stopped while sending it', async () => {
    const { outboxId, messageId } = await queue();
    pass(8);
    let handed = () => {};
    const taken = new Promise<void>((resolve) => {
      handed = resolve;
    });
    // The provider takes it and the process dies before it hears of that.
    void sendNext(
      sender({
        outbound: {
          send: async (m) => {
            await fake.outbound.send(m);
            handed();
            return new Promise<never>(() => {});
          },
        },
      }),
    );
    await taken;
    expect(await recoverSending(sender())).toBe(1);
    expect(await sendNext(sender())).toBe(false);
    pass(48 * HOURS);
    expect(await sendNext(sender())).toBe(false);
    expect((await row(outboxId)).state).toBe('unknown');
    expect(fake.sent).toHaveLength(1);
    expect(await problems()).toEqual([{ message_id: messageId, kind: 'send_problem' }]);
  });

  it('is not sent by a database that was put back to before it was sent', async () => {
    const sent = await queue();
    const undone = await queue({ subject: 'Undone' });
    await sendMarkers(store).write(sent.outboxId, 'sending', server.clock.now);
    await sendMarkers(store).write(undone.outboxId, 'cancelled', server.clock.now);
    pass(8);
    while (await sendNext(sender()));
    expect(fake.sent).toHaveLength(0);
    expect((await row(sent.outboxId)).state).toBe('unknown');
    expect((await row(undone.outboxId)).state).toBe('cancelled');
    expect((await outgoing()).map((m) => m.id)).toEqual([sent.messageId]);
  });

  it('does not take another press of Send while a send is unknown', async () => {
    const made = await draft();
    await enqueueSend(queuer(), owner, made.id, made.version);
    pass(8);
    fake.faults.send = 'unknown-after-accept';
    await sendNext(sender());
    await expect(enqueueSend(queuer(), owner, made.id, made.version)).rejects.toMatchObject({
      code: 'unconfirmed',
    });
  });

  it('asks before it takes "unknown" for a failure', async () => {
    const { outboxId, messageId } = await queue();
    pass(8);
    fake.faults.send = 'unknown-after-accept';
    await sendNext(sender());
    expect((await row(outboxId)).state).toBe('unknown');
    expect(await problems()).toEqual([{ message_id: messageId, kind: 'send_problem' }]);

    fake.faults.send = 'accepted';
    const [one, two] = await Promise.all([
      resendSend(actor(), owner, outboxId),
      resendSend(actor(), owner, outboxId),
    ]);
    expect(one).toBe(two);
    expect((await row(outboxId)).state).toBe('cancelled');
    await sendNext(sender());
    expect(await sendNext(sender())).toBe(false);
    expect((await row(one as string)).state).toBe('sent');
    // The first try and the one he asked for.
    expect(fake.sent).toHaveLength(2);
    expect(await confirmSend(actor(), owner, one as string)).toBe(false);
  });

  it('takes his word that it arrived, once', async () => {
    const { outboxId, draftId } = await queue();
    pass(8);
    fake.faults.send = 'unknown-after-accept';
    await sendNext(sender());
    expect(await confirmSend(actor(), owner, outboxId)).toBe(true);
    expect(await confirmSend(actor(), owner, outboxId)).toBe(false);
    expect((await row(outboxId)).state).toBe('sent');
    expect(await drafts()).not.toContainEqual({ id: draftId });
    expect(await known('ann@example.com')).toBe(true);
    expect(await resendSend(actor(), owner, outboxId)).toBeNull();
    expect(fake.sent).toHaveLength(1);
  });
});

/** Its conversation to the bin, and out of it for good. */
async function deleteForGood(messageId: string) {
  const thread = await server.db
    .selectFrom('messages')
    .select('thread_id')
    .where('id', '=', messageId)
    .executeTakeFirstOrThrow();
  const does = async (action: 'trash' | 'purge', folder: 'sent' | 'trash') =>
    act(server.db, owner, {
      action,
      target: { threadId: thread.thread_id, folder },
      upTo: await latestSeq(server.db, owner),
    });
  await does('trash', 'sent');
  return does('purge', 'trash');
}

describe('when it cannot go', () => {
  it('waits while the mail bucket cannot be reached', async () => {
    const { outboxId } = await queue();
    pass(8);
    const down: ObjectStore = {
      ...store,
      get: async () => {
        throw new Error('down');
      },
    };
    await sendNext(sender({ markers: sendMarkers(down) }));
    const waiting = await row(outboxId);
    expect(waiting.state).toBe('queued');
    expect(waiting.next_at.getTime()).toBeGreaterThan(server.clock.now.getTime());
    expect(fake.sent).toHaveLength(0);
    pass(HOURS);
    await sendNext(sender());
    expect((await row(outboxId)).state).toBe('sent');
  });

  it('still goes when the bucket stored the note and answered with an error', async () => {
    const { outboxId } = await queue();
    pass(8);
    let lost = true;
    const flaky: ObjectStore = {
      ...store,
      put: async (key, bytes, meta) => {
        await store.put(key, bytes, meta);
        if (lost) {
          lost = false;
          throw new Error('socket timeout');
        }
      },
    };
    await sendNext(sender({ markers: sendMarkers(flaky) }));
    expect((await row(outboxId)).state).toBe('queued');
    pass(HOURS);
    await sendNext(sender());
    expect((await row(outboxId)).state).toBe('sent');
    expect(fake.sent).toHaveLength(1);
  });

  it('is failed, with its draft open, when the provider reached nobody', async () => {
    const { outboxId, draftId, messageId } = await queue({ cc: [{ address: 'bo@example.net' }] });
    pass(8);
    await sendNext(
      sender({
        outbound: {
          send: async () => ({
            kind: 'accepted',
            providerMessageId: 'id@example.org',
            recipients: [
              { address: 'ann@example.com', state: 'suppressed' },
              { address: 'bo@example.net', state: 'bounced' },
            ],
          }),
        },
      }),
    );
    expect(await row(outboxId)).toMatchObject({ state: 'failed', code: 'unreached' });
    expect(await drafts()).toContainEqual({ id: draftId });
    expect(await known('ann@example.com')).toBe(false);
    expect(await problems()).toEqual([{ message_id: messageId, kind: 'send_problem' }]);
    const states = await server.db
      .selectFrom('outbox_recipients')
      .select('state')
      .orderBy('address')
      .execute();
    expect(states.map((s) => s.state)).toEqual(['suppressed', 'bounced']);
  });

  it('does not go after its mail was deleted for good', async () => {
    const { outboxId, messageId } = await queue();
    const purged = await deleteForGood(messageId as string);
    expect(purged?.cancelled).toEqual([outboxId]);
    pass(60);
    expect(await sendNext(sender())).toBe(false);
    expect((await row(outboxId)).state).toBe('cancelled');
    expect(fake.sent).toHaveLength(0);
  });

  it('does not go later when its mail was deleted while the provider was being asked', async () => {
    const { outboxId, messageId } = await queue();
    pass(8);
    await sendNext(
      sender({
        outbound: {
          send: async () => {
            await deleteForGood(messageId as string);
            return { kind: 'retry', reason: 'busy' };
          },
        },
      }),
    );
    pass(HOURS);
    while (await sendNext(sender()));
    expect((await row(outboxId)).state).toBe('cancelled');
    expect(fake.sent).toHaveLength(0);
  });

  it('lets the draft be sent anew when a mail of unknown fate is deleted', async () => {
    const { outboxId, messageId, draftId } = await queue();
    pass(8);
    fake.faults.send = 'unknown-after-accept';
    await sendNext(sender());
    await deleteForGood(messageId as string);
    expect((await row(outboxId)).state).toBe('cancelled');
    await expect(enqueueSend(queuer(), owner, draftId, 1)).resolves.toBeDefined();
  });

  it('records an answer that comes after the send was called unknown', async () => {
    const { outboxId, draftId } = await queue();
    pass(8);
    await sendNext(
      sender({
        outbound: {
          send: async (m) => {
            // Another start of the server, meanwhile.
            await recoverSending(sender());
            return fake.outbound.send(m);
          },
        },
      }),
    );
    expect((await row(outboxId)).state).toBe('sent');
    expect(await drafts()).not.toContainEqual({ id: draftId });
    expect(await resendSend(actor(), owner, outboxId)).toBeNull();
  });

  it('tries again later, and gives up after a day with word of it', async () => {
    const { outboxId, messageId, draftId } = await queue();
    pass(8);
    fake.faults.send = 'retry';
    await sendNext(sender());
    const first = await row(outboxId);
    expect(first).toMatchObject({ state: 'queued', attempts: 1 });
    expect(await sendMarkers(store).read(outboxId)).toBeNull();
    expect(await sendNext(sender())).toBe(false);
    let waited = 0;
    while ((await row(outboxId)).state === 'queued' && waited < 100 * HOURS) {
      pass(HOURS);
      waited += HOURS;
      await sendNext(sender());
      const next = (await row(outboxId)).next_at.getTime() - server.clock.now.getTime();
      expect(next).toBeLessThanOrEqual(HOURS * 1000);
    }
    expect(waited).toBeGreaterThanOrEqual(23 * HOURS);
    expect(waited).toBeLessThanOrEqual(25 * HOURS);
    expect(await row(outboxId)).toMatchObject({ state: 'failed', code: 'gave_up' });
    expect(await drafts()).toContainEqual({ id: draftId });
    expect(await problems()).toEqual([{ message_id: messageId, kind: 'send_problem' }]);
    expect(fake.sent).toHaveLength(0);
  });

  it('is not tried again a day after its first try, as after a restore that forgot giving up', async () => {
    const { outboxId } = await queue();
    pass(8);
    fake.faults.send = 'retry';
    await sendNext(sender());
    // As a backup made then still has it: waiting. He was told since that it had not gone.
    fake.faults.send = 'accepted';
    pass(25 * HOURS);
    while (await sendNext(sender()));
    expect(fake.sent).toHaveLength(0);
    expect(await row(outboxId)).toMatchObject({ state: 'failed', code: 'gave_up' });
  });

  it('never waits longer than an hour, whatever it is told', async () => {
    const { outboxId } = await queue();
    pass(8);
    await sendNext(
      sender({
        outbound: {
          send: async () => ({ kind: 'retry', reason: 'busy', afterMs: 31_536_000_000 }),
        },
      }),
    );
    const next = (await row(outboxId)).next_at.getTime() - server.clock.now.getTime();
    expect(next).toBe(HOURS * 1000);
  });

  it('stops at the cap of recipients a day', async () => {
    const people = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ address: `p${i}@example.net` }));
    const first = await queue({ to: people(3) });
    const second = await queue({ to: people(2), subject: 'Two' });
    pass(8);
    while (await sendNext(sender({ dailyLimit: 4 })));
    const states = [await row(first.outboxId), await row(second.outboxId)];
    expect(states.map((s) => [s.state, s.code])).toEqual([
      ['sent', null],
      ['failed', 'daily_limit'],
    ]);
    expect(fake.sent).toHaveLength(1);
    expect(await problems()).toEqual([{ message_id: second.messageId, kind: 'send_problem' }]);
    // The next day there is room again.
    pass(25 * HOURS);
    const third = await queue({ to: people(2), subject: 'Three' });
    pass(8);
    await sendNext(sender({ dailyLimit: 4 }));
    expect((await row(third.outboxId)).state).toBe('sent');
  });

  it('says why a refused mail did not go, and lets the draft be sent again', async () => {
    const { outboxId, messageId, draftId } = await queue();
    pass(8);
    fake.faults.send = 'refused';
    await sendNext(sender());
    expect(await row(outboxId)).toMatchObject({
      state: 'failed',
      code: 'fake',
      reason: 'refused by the fake provider',
    });
    expect(await problems()).toEqual([{ message_id: messageId, kind: 'send_problem' }]);
    expect(await drafts()).toContainEqual({ id: draftId });
    expect(await known('ann@example.com')).toBe(false);
    // The old bytes are not sent again: he may have changed the draft since.
    expect(await resendSend(actor(), owner, outboxId)).toBeNull();

    await server.db.updateTable('drafts').set({ version: 2, body_text: 'Yes, at one.' }).execute();
    fake.faults.send = 'accepted';
    const second = await enqueueSend(queuer(), owner, draftId, 2);
    pass(8);
    await sendNext(sender());
    expect((await outgoing()).map((m) => m.id)).toEqual([second.messageId]);
    expect((await row(outboxId)).state).toBe('cancelled');
    expect(wire()).toContain('at one.');
  });

  it('can be given up on, which removes it', async () => {
    const { outboxId, draftId } = await queue();
    pass(8);
    fake.faults.send = 'refused';
    await sendNext(sender());
    expect(await discardSend(actor(), owner, outboxId)).toBe(true);
    expect(await discardSend(actor(), owner, outboxId)).toBe(false);
    expect(await outgoing()).toEqual([]);
    expect(await drafts()).toContainEqual({ id: draftId });
  });

  it('tells the phone', async () => {
    await server.db
      .insertInto('push_subscriptions')
      .values({
        owner_id: owner,
        session_hash: (
          await server.db.selectFrom('sessions').select('token_hash').executeTakeFirstOrThrow()
        ).token_hash,
        endpoint: 'https://push.example/phone',
        p256dh: 'k',
        auth: 'a',
        preview: 'full',
        show_codes: false,
      })
      .execute();
    await queue();
    pass(8);
    fake.faults.send = 'refused';
    await sendNext(sender());
    const alerts: { title: string; body?: string; url: string }[] = [];
    await sendDue({
      db: server.db,
      log: server.deps.log,
      clock: () => server.clock.now,
      send: async (_, payload) => {
        alerts.push(JSON.parse(payload));
        return 201;
      },
    });
    expect(alerts).toEqual([
      expect.objectContaining({ title: 'A mail was not sent', body: 'Re: Lunch' }),
    ]);
    expect(alerts[0]?.url).toMatch(/^\/sent\//);
  });
});

describe('what cannot be queued', () => {
  const refusal = async (over: Draft, limits?: { bytes: number; recipients: number }) => {
    const made = await draft(over);
    const deps = { ...queuer(), ...(limits && { limits }) };
    const error = await enqueueSend(deps, owner, made.id, made.version).then(
      () => null,
      (error: unknown) => error,
    );
    expect(error).toBeInstanceOf(SendError);
    expect(await outgoing()).toEqual([]);
    return (error as SendError).code;
  };

  it('a draft that has moved on, or is gone', async () => {
    const made = await draft();
    await expect(enqueueSend(queuer(), owner, made.id, 2)).rejects.toMatchObject({
      code: 'stale',
    });
    await expect(enqueueSend(queuer(), owner, randomUUID(), 1)).rejects.toMatchObject({
      code: 'gone',
    });
    await expect(enqueueSend(queuer(), randomUUID(), made.id, 1)).rejects.toMatchObject({
      code: 'gone',
    });
  });

  it('nobody, too many, too much, an address not his or not sendable', async () => {
    expect(await refusal({ to: [] })).toBe('no_recipients');
    expect(
      await refusal({ cc: [{ address: 'b@example.net' }] }, { bytes: 1e7, recipients: 1 }),
    ).toBe('too_many_recipients');
    expect(await refusal({ text: 'x'.repeat(2000) }, { bytes: 1000, recipients: 50 })).toBe(
      'too_large',
    );
    expect(await refusal({ from: 'boss@example.com' })).toBe('from_not_allowed');
    expect(await refusal({ to: [{ address: 'สมชาย@example.com' }] })).toBe('bad_address');
  });

  it('sends from a tagged form of an address of his', async () => {
    await queue({ from: 'me+shop@example.org' });
    pass(8);
    await sendNext(sender());
    expect(fake.sent[0]?.from).toBe('me+shop@example.org');
  });
});
