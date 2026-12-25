/** What the provider says became of a mail, on the sends it is about and on no other. */
import { randomUUID } from 'node:crypto';
import { createFakeProvider, type FakeProvider } from '@jodmai/providers/fake';
import { memoryObjectStore } from '@jodmai/providers/object-store';
import type { DeliveryEvent } from '@jodmai/providers/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { enqueueSend } from '../../src/outbox/enqueue.ts';
import { applyEvent, pullEvents } from '../../src/outbox/events.ts';
import { sendMarkers } from '../../src/outbox/markers.ts';
import { sendNext } from '../../src/outbox/sender.ts';
import { sendDue } from '../../src/push/queue.ts';
import { type Harness, harness } from '../auth/app.ts';

let server: Harness;
let owner: string;
let fake: FakeProvider;

beforeEach(async () => {
  server = await harness();
  const browser = server.browser();
  await browser.claim();
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  await browser.post('/api/addresses', { address: 'me@example.org' });
  fake = createFakeProvider();
});
afterEach(async () => {
  await server.close();
});

const tick = (seconds: number) => {
  server.clock.now = new Date(server.clock.now.getTime() + seconds * 1000);
};

/** A mail to Ann and Bo, handed to the fake provider. */
async function sent(send: 'accepted' | 'unknown-after-accept' = 'accepted', subject = 'Hello') {
  fake.faults.send = send;
  const draft = await server.db
    .insertInto('drafts')
    .values({
      owner_id: owner,
      reply_to: null,
      from_address: 'me@example.org',
      to_list: JSON.stringify([{ address: 'Ann@example.net' }, { address: 'bo@example.net' }]),
      subject,
      body_text: 'Hi.',
      body_html: null,
      in_reply_to: null,
    })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow();
  const queued = await enqueueSend(
    {
      db: server.db,
      blobs: server.deps.blobs,
      reader: server.deps.reader,
      clock: () => server.clock.now,
      limits: { bytes: 1e7, recipients: 50 },
    },
    owner,
    draft.id,
    draft.version,
  );
  tick(8);
  await sendNext({
    db: server.db,
    blobs: server.deps.blobs,
    outbound: fake.outbound,
    markers: sendMarkers(memoryObjectStore()),
    log: server.deps.log,
    clock: () => server.clock.now,
    dailyLimit: 200,
  });
  return queued;
}

const event = (over: Partial<DeliveryEvent>): DeliveryEvent => ({
  id: randomUUID(),
  providerMessageId: 'fake-1',
  recipient: 'ann@example.net',
  from: 'me@example.org',
  subject: 'Hello',
  at: server.clock.now,
  type: 'delivered',
  ...over,
});

const apply = (over: Partial<DeliveryEvent>) =>
  applyEvent({ db: server.db, log: server.deps.log, clock: () => server.clock.now }, event(over));

const states = async (outboxId: string) =>
  (
    await server.db
      .selectFrom('outbox_recipients')
      .select(['address', 'state'])
      .where('outbox_id', '=', outboxId)
      .orderBy('address')
      .execute()
  ).map((row) => `${row.address} ${row.state}`);
const state = async (outboxId: string) =>
  (
    await server.db
      .selectFrom('outbox')
      .select('state')
      .where('id', '=', outboxId)
      .executeTakeFirstOrThrow()
  ).state;
const problems = () =>
  server.db
    .selectFrom('notifications')
    .select('message_id')
    .where('kind', '=', 'send_problem')
    .execute();

describe('delivery events', () => {
  it('mark the recipient they speak of', async () => {
    const { outboxId } = await sent();
    await apply({});
    expect(await states(outboxId)).toEqual(['Ann@example.net delivered', 'bo@example.net queued']);
    expect(await problems()).toEqual([]);
    // Older news arriving late changes nothing.
    await apply({ type: 'deferred' });
    expect(await states(outboxId)).toEqual(['Ann@example.net delivered', 'bo@example.net queued']);
  });

  it('a bounce is marked and told of', async () => {
    const { outboxId, messageId } = await sent();
    await apply({ recipient: 'bo@example.net', type: 'bounced', detail: '550 no such user' });
    expect(await states(outboxId)).toEqual(['Ann@example.net queued', 'bo@example.net bounced']);
    expect(await problems()).toEqual([{ message_id: messageId }]);
    expect(await state(outboxId)).toBe('sent');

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
    const alerts: { title: string }[] = [];
    await sendDue({
      db: server.db,
      log: server.deps.log,
      clock: () => server.clock.now,
      send: async (_, payload) => {
        alerts.push(JSON.parse(payload));
        return 201;
      },
    });
    expect(alerts.map((a) => a.title)).toEqual(['A mail did not reach everyone']);
  });

  it('keep the worst news of a recipient, in whatever order it comes', async () => {
    const { outboxId } = await sent();
    await apply({ type: 'bounced' });
    await apply({ type: 'delivered' });
    await apply({ recipient: 'bo@example.net', type: 'delivered' });
    await apply({ recipient: 'bo@example.net', type: 'complained' });
    expect(await states(outboxId)).toEqual([
      'Ann@example.net bounced',
      'bo@example.net complained',
    ]);
  });

  it('that come before their send is settled wait in the bucket for it', async () => {
    const { outboxId } = await sent('unknown-after-accept');
    // The answer still hangs, as far as the database knows.
    await server.db.updateTable('outbox').set({ state: 'sending' }).execute();
    fake.emit(event({ providerMessageId: 'their-id' }));
    const deps = {
      db: server.db,
      log: server.deps.log,
      clock: () => server.clock.now,
      events: fake.events,
    };
    expect(await pullEvents(deps)).toBe(0);
    expect(await fake.events.pull(10)).toHaveLength(1);
    await server.db.updateTable('outbox').set({ state: 'unknown' }).execute();
    expect(await pullEvents(deps)).toBe(1);
    expect(await state(outboxId)).toBe('sent');
  });

  it('about nothing here are dropped once they are old', async () => {
    fake.emit(event({ providerMessageId: 'x', subject: 'No such' }));
    const deps = {
      db: server.db,
      log: server.deps.log,
      clock: () => server.clock.now,
      events: fake.events,
    };
    expect(await pullEvents(deps)).toBe(0);
    tick(11 * 60);
    expect(await pullEvents(deps)).toBe(1);
    expect(await fake.events.pull(10)).toEqual([]);
  });

  it('of which one cannot be written down do not hold up the rest', async () => {
    const { outboxId } = await sent();
    fake.emit(event({ detail: 'a\u0000b' }));
    fake.emit(event({ recipient: 'bo@example.net' }));
    const deps = {
      db: server.db,
      log: server.deps.log,
      clock: () => server.clock.now,
      events: fake.events,
    };
    expect(await pullEvents(deps)).toBe(1);
    expect(await states(outboxId)).toContain('bo@example.net delivered');
    expect(await fake.events.pull(10)).toHaveLength(1);
  });

  it('are applied once however often they come', async () => {
    const { outboxId } = await sent();
    const id = randomUUID();
    await apply({ id, type: 'deferred' });
    await server.db.updateTable('outbox_recipients').set({ state: 'queued' }).execute();
    await apply({ id, type: 'bounced' });
    expect(await states(outboxId)).toEqual(['Ann@example.net queued', 'bo@example.net queued']);
  });

  it('change nothing when they are about no send of this server', async () => {
    const { outboxId } = await sent();
    await apply({ providerMessageId: 'other', type: 'bounced', subject: 'Something else' });
    await apply({ providerMessageId: 'other', type: 'bounced', from: 'x@example.org' });
    await apply({ recipient: 'nobody@example.net', type: 'bounced' });
    expect(await states(outboxId)).toEqual(['Ann@example.net queued', 'bo@example.net queued']);
    expect(await problems()).toEqual([]);
  });

  it('settle an unknown send when exactly one fits within the hour', async () => {
    const { outboxId } = await sent('unknown-after-accept');
    // The id the provider would have answered with was never heard.
    await apply({ providerMessageId: 'their-id', at: server.clock.now });
    expect(await state(outboxId)).toBe('sent');
    // Of Bo nothing has been said.
    expect(await states(outboxId)).toEqual(['Ann@example.net delivered', 'bo@example.net pending']);
    expect(
      await server.db
        .selectFrom('messages')
        .select('wire_id')
        .where('direction', '=', 'out')
        .execute(),
    ).toEqual([{ wire_id: 'their-id' }]);
    expect(await server.db.selectFrom('drafts').select('id').execute()).toEqual([]);
  });

  it('settle none when two fit, or none is near in time', async () => {
    const first = await sent('unknown-after-accept');
    const second = await sent('unknown-after-accept');
    await apply({ providerMessageId: 'their-id' });
    expect([await state(first.outboxId), await state(second.outboxId)]).toEqual([
      'unknown',
      'unknown',
    ]);
    const third = await sent('unknown-after-accept', 'Later');
    tick(2 * 3600);
    await apply({ providerMessageId: 'their-id', subject: 'Later' });
    expect(await state(third.outboxId)).toBe('unknown');
  });

  it('are taken from the provider and acknowledged when written down', async () => {
    const { outboxId } = await sent();
    fake.emit(event({ recipient: 'bo@example.net' }));
    const deps = {
      db: server.db,
      log: server.deps.log,
      clock: () => server.clock.now,
      events: fake.events,
    };
    expect(await pullEvents(deps)).toBe(1);
    expect(await states(outboxId)).toContain('bo@example.net delivered');
    expect(await fake.events.pull(10)).toEqual([]);
  });
});
