import { cloudflareInbound } from '@jodmai/providers/cloudflare/inbound';
import { writtenAddress } from '@jodmai/providers/cloudflare/wire';
import { inboundContract } from '@jodmai/providers/contract';
import { memoryObjectStore } from '@jodmai/providers/object-store';
import type { ObjectStore } from '@jodmai/providers/types';
import { describe, expect, it } from 'vitest';

const bytes = (text: string) => new TextEncoder().encode(text);
let delivered = 0;

/** What the Worker would write for one arriving mail. */
async function deliver(store: ObjectStore, raw: Uint8Array, from: string, to: string) {
  const key = `${1_800_000_000_000 + delivered++}-0000.eml`;
  await store.put(`inbound/${key}`, raw, {
    from: writtenAddress(from),
    to: writtenAddress(to),
    v: '1',
  });
  return key;
}

inboundContract('cloudflare', async () => {
  const store = memoryObjectStore();
  return {
    source: cloudflareInbound(store),
    deliver: async (raw, from, to) => {
      await deliver(store, raw, from, to);
    },
  };
});

describe('mail in the bucket', () => {
  it('comes with the envelope as sent, when it was taken and which Worker took it', async () => {
    const store = memoryObjectStore();
    await deliver(store, bytes('a'), 'สมชาย@example.com', '');
    const [message] = await cloudflareInbound(store).pull(10);
    expect(message).toMatchObject({ from: 'สมชาย@example.com', to: '', workerVersion: '1' });
    expect(message?.receivedAt.getTime()).toBeGreaterThanOrEqual(1_800_000_000_000);
  });

  it('moves to done/ when taken, where it can be read again', async () => {
    const store = memoryObjectStore();
    const key = await deliver(store, bytes('a'), 'a@example.com', 'me@example.org');
    const source = cloudflareInbound(store);
    const [message] = await source.pull(10);
    if (message) await source.ack(message);
    // Said twice, as when the first answer was lost.
    if (message) await source.ack(message);
    expect((await store.list('done/', 10)).map((o) => o.key)).toEqual([`done/${key}`]);
    const [kept] = (await source.kept?.()) ?? [];
    expect(kept?.key).toBe(key);
    expect(await (await kept?.open())?.raw()).toEqual(bytes('a'));
  });

  it('is not said to be taken when it could not be moved', async () => {
    const store = memoryObjectStore();
    await deliver(store, bytes('a'), 'a@example.com', 'me@example.org');
    const failing = { ...store, move: () => Promise.reject(new Error('the bucket is away')) };
    const source = cloudflareInbound(failing);
    const [message] = await source.pull(10);
    await expect(source.ack(message as NonNullable<typeof message>)).rejects.toThrow('away');
  });

  it('does not hold up other mail when what is beside it cannot be read', async () => {
    const store = memoryObjectStore();
    const bad = await deliver(store, bytes('bad'), 'a@example.com', 'me@example.org');
    await deliver(store, bytes('good'), 'b@example.com', 'me@example.org');
    const source = cloudflareInbound({
      ...store,
      head: (key) =>
        key.endsWith(bad) ? Promise.reject(new Error('cannot tell')) : store.head(key),
    });
    const [first, second] = await source.pull(10);
    await expect(first?.raw()).rejects.toThrow('cannot tell');
    expect(await second?.raw()).toEqual(bytes('good'));
  });
});
