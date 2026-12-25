/** Behaviour every provider must show. Run these from a test file of the provider. */
import { describe, expect, it } from 'vitest';
import type { InboundSource, OutboundSender } from './types.ts';

export type InboundSetup = () => Promise<{
  source: InboundSource;
  /** Puts a message where the source will find it. */
  deliver(raw: Uint8Array, from: string, to: string): Promise<void>;
}>;

export type OutboundSetup = () => Promise<{
  sender: OutboundSender;
  /** The messages the provider has taken, byte for byte. */
  accepted(): Promise<Uint8Array[]>;
}>;

// Legacy 8-bit bytes and a bare CR: nothing may be re-encoded on the way through.
const raw = new Uint8Array([0x53, 0x3a, 0x20, 0xc3, 0x28, 0xff, 0x00, 0x0d, 0x0a, 0x0d, 0x78]);

export function inboundContract(name: string, factory: InboundSetup): void {
  describe(`${name} inbound`, () => {
    it('returns a delivered message until it is acknowledged, then never again', async () => {
      const { source, deliver } = await factory();
      await deliver(raw, 'from@example.com', 'me@example.org');
      const [first] = await source.pull(10);
      const [again] = await source.pull(10);
      expect(first?.key).toBeDefined();
      expect(again?.key).toBe(first?.key);
      expect(first).toMatchObject({ from: 'from@example.com', to: 'me@example.org' });
      expect(await first?.raw()).toEqual(raw);

      if (first) await source.ack(first);
      expect(await source.pull(10)).toEqual([]);
    });

    it('returns at most the number asked for', async () => {
      const { source, deliver } = await factory();
      for (const to of ['a@example.org', 'b@example.org', 'c@example.org']) {
        await deliver(raw, 'from@example.com', to);
      }
      expect(await source.pull(2)).toHaveLength(2);
    });
  });
}

export function outboundContract(name: string, factory: OutboundSetup): void {
  describe(`${name} outbound`, () => {
    it('hands the message over unchanged and reports every recipient', async () => {
      const { sender, accepted } = await factory();
      const recipients = ['a@example.net', 'b@example.net'];
      // What the app builds is text: headers in ASCII, a body that may not be.
      const mime = new TextEncoder().encode('Subject: hi\r\n\r\nสวัสดี \t\r\n');
      const result = await sender.send({ from: 'me@example.org', recipients, mime });
      expect(result).toMatchObject({
        kind: 'accepted',
        providerMessageId: expect.stringMatching(/./),
      });
      if (result.kind !== 'accepted') return;
      expect(result.recipients.map((r) => r.address)).toEqual(recipients);
      expect(await accepted()).toEqual([mime]);
    });
  });
}
