import { cloudflareEvents } from '@jodmai/providers/cloudflare/events';
import { memoryObjectStore } from '@jodmai/providers/object-store';
import { describe, expect, it } from 'vitest';

const put = (store: ReturnType<typeof memoryObjectStore>, key: string, value: unknown) =>
  store.put(
    key,
    new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)),
  );

const event = (kind: string, more: object = {}, eventId = 'e-1') => ({
  type: `cf.email.sending.message.${kind}`,
  source: { type: 'email.sending', domain: 'example.org' },
  payload: {
    eventId,
    messageId: 'abc@example.org',
    sender: 'me@example.org',
    recipient: 'ann@example.net',
    subject: 'Hello',
    ...more,
  },
  metadata: { eventTimestamp: '2026-12-01T10:00:00.000Z' },
});

describe('cloudflare events', () => {
  it('reads what the Worker wrote and removes it when acknowledged', async () => {
    const store = memoryObjectStore();
    await put(store, 'events/1.json', event('bounced', { bounce: { reason: '550 unknown' } }));
    const source = cloudflareEvents(store);
    const [read] = await source.pull(10);
    expect(read).toEqual({
      id: 'e-1',
      providerMessageId: 'abc@example.org',
      recipient: 'ann@example.net',
      from: 'me@example.org',
      subject: 'Hello',
      at: new Date('2026-12-01T10:00:00.000Z'),
      type: 'bounced',
      detail: '550 unknown',
    });
    expect(await source.pull(10)).toHaveLength(1);
    await source.ack(read as NonNullable<typeof read>);
    expect(await source.pull(10)).toEqual([]);
    expect(await store.list('events/', 10)).toEqual([]);
  });

  it.each([
    ['delivered', { delivery: { smtpResponse: '250 OK' } }, '250 OK'],
    ['deferred', { bounce: { reason: '451 later' } }, '451 later'],
    ['failed', { failure: { reason: 'delivery_failed' } }, 'delivery_failed'],
    [
      'rejected',
      { rejection: { reason: 'suppressed', detail: 'Recipient is suppressed' } },
      'Recipient is suppressed',
    ],
    ['complained', {}, undefined],
  ])('knows %s', async (kind, more, detail) => {
    const store = memoryObjectStore();
    await put(store, 'events/1.json', event(kind, more));
    const [read] = await cloudflareEvents(store).pull(10);
    expect([read?.type, read?.detail]).toEqual([kind, detail]);
  });

  it('hands on no character a database refuses', async () => {
    const store = memoryObjectStore();
    const bad = event('bounced', { bounce: { reason: '550\u0000 no\ud800' }, subject: 'a\u0000b' });
    await put(store, 'events/1.json', bad);
    const [read] = await cloudflareEvents(store).pull(10);
    expect([read?.detail, read?.subject]).toEqual(['550 no\ufffd', 'ab']);
  });

  it('sets aside what it cannot read, and goes on', async () => {
    const store = memoryObjectStore();
    await put(store, 'events/1.json', 'not json');
    await put(store, 'events/2.json', { type: 'cf.r2.object.created', payload: {} });
    await put(store, 'events/3.json', event('delivered', { recipient: undefined }));
    await put(store, 'events/4.json', event('delivered', {}, 'e-4'));
    const source = cloudflareEvents(store);
    expect((await source.pull(10)).map((one) => one.id)).toEqual(['e-4']);
    expect((await store.list('events/', 10)).map((o) => o.key)).toEqual(['events/4.json']);
    expect((await store.list('events-unread/', 10)).map((o) => o.key)).toEqual([
      'events-unread/1.json',
      'events-unread/2.json',
      'events-unread/3.json',
    ]);
  });
});
