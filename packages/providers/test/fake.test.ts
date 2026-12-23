import { inboundContract, outboundContract } from '@jodmai/providers/contract';
import { createFakeProvider } from '@jodmai/providers/fake';
import { describe, expect, it } from 'vitest';

const bytes = (text: string) => new TextEncoder().encode(text);
const mime = bytes('Subject: hi\r\n\r\nbody\r\n');
const message = { from: 'me@example.com', recipients: ['you@example.net'], mime };

inboundContract('fake', async () => {
  const provider = createFakeProvider();
  return {
    source: provider.inbound,
    deliver: async (raw, from, to) => {
      provider.deliver(raw, from, to);
    },
  };
});

outboundContract('fake', async () => {
  const provider = createFakeProvider();
  return { sender: provider.outbound, accepted: async () => provider.sent.map((s) => s.mime) };
});

describe('the fake provider', () => {
  it('passes on the verdicts it was given', async () => {
    const provider = createFakeProvider();
    const auth = { spf: 'pass', dkim: 'fail', dmarc: 'none' } as const;
    provider.deliver(mime, 'a@example.com', 'me@example.org', auth);
    provider.deliver(mime, 'b@example.com', 'me@example.org');
    const [first, second] = await provider.inbound.pull(10);
    expect(first?.auth).toEqual(auth);
    expect(second?.auth).toBeUndefined();
    expect(first?.key).toMatch(/^\d+-[0-9a-f-]{36}\.eml$/);
  });

  it('hands out bytes a caller cannot change', async () => {
    const provider = createFakeProvider();
    const raw = bytes('a');
    provider.deliver(raw, 'a@example.com', 'me@example.org');
    raw[0] = 0;
    const [first] = await provider.inbound.pull(1);
    (await first?.raw())?.fill(0);
    expect(await first?.raw()).toEqual(bytes('a'));
  });

  it('can repeat a delivery, and can fail to pull or to acknowledge', async () => {
    const provider = createFakeProvider();
    provider.deliver(mime, 'a@example.com', 'me@example.org');
    provider.faults.duplicatePulls = true;
    const pulled = await provider.inbound.pull(10);
    expect(pulled.map((m) => m.key)).toEqual([pulled[0]?.key, pulled[0]?.key]);

    provider.faults.ackThrows = true;
    await expect(provider.inbound.ack(pulled[0] as never)).rejects.toThrow();
    provider.faults.pullThrows = true;
    await expect(provider.inbound.pull(10)).rejects.toThrow();

    provider.faults.pullThrows = false;
    provider.faults.duplicatePulls = false;
    expect(await provider.inbound.pull(10)).toHaveLength(1);
  });

  it.each(['refused', 'retry'] as const)('takes nothing when the send is %s', async (kind) => {
    const provider = createFakeProvider();
    provider.faults.send = kind;
    expect((await provider.outbound.send(message)).kind).toBe(kind);
    expect(provider.sent).toEqual([]);
  });

  it('keeps the message when the answer is lost after accepting', async () => {
    const provider = createFakeProvider();
    provider.faults.send = 'unknown-after-accept';
    expect((await provider.outbound.send(message)).kind).toBe('unknown');
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]?.recipients).toEqual(message.recipients);
  });

  it('answers after the set delay', async () => {
    const provider = createFakeProvider();
    provider.faults.delayMs = 40;
    const started = performance.now();
    await provider.outbound.send(message);
    expect(performance.now() - started).toBeGreaterThanOrEqual(35);
  });

  it('serves emitted events until they are acknowledged', async () => {
    const provider = createFakeProvider();
    const event = {
      id: 'e1',
      providerMessageId: 'fake-1',
      recipient: 'you@example.net',
      at: new Date(0),
      type: 'bounced',
    } as const;
    provider.emit(event);
    expect(await provider.events.pull(10)).toEqual([event]);
    expect(await provider.events.pull(10)).toEqual([event]);
    await provider.events.ack(event);
    expect(await provider.events.pull(10)).toEqual([]);
  });
});
