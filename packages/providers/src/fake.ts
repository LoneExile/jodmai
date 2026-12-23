import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AuthVerdicts } from '@jodmai/core/types';
import type { DeliveryEvent, EventSource, Inbound, Provider } from './types.ts';

export type FakeFaults = {
  /** Every pending message is returned twice. */
  duplicatePulls: boolean;
  pullThrows: boolean;
  ackThrows: boolean;
  send: 'accepted' | 'refused' | 'retry' | 'unknown-after-accept';
  delayMs: number;
};

export type FakeProvider = Provider & {
  events: EventSource;
  faults: FakeFaults;
  sent: { from: string; recipients: string[]; mime: Uint8Array }[];
  /** Puts a message into the fake's holding area and returns its key. */
  deliver(raw: Uint8Array, from: string, to: string, auth?: AuthVerdicts): string;
  emit(event: DeliveryEvent): void;
};

export function createFakeProvider(): FakeProvider {
  const waiting = new Map<string, Inbound>();
  const events = new Map<string, DeliveryEvent>();
  const sent: FakeProvider['sent'] = [];
  const faults: FakeFaults = {
    duplicatePulls: false,
    pullThrows: false,
    ackThrows: false,
    send: 'accepted',
    delayMs: 0,
  };
  const limit = 25 * 1024 * 1024;

  return {
    id: 'fake',
    faults,
    sent,
    async capabilities() {
      return {
        maxInboundBytes: limit,
        maxOutboundBytes: limit,
        maxRecipients: 50,
        verifiedRecipientsOnly: false,
        events: true,
      };
    },
    async diagnose() {
      return [{ id: 'fake', ok: true, detail: 'fake provider' }];
    },
    deliver(raw, from, to, auth) {
      const key = `${Date.now()}-${randomUUID()}.eml`;
      const stored = raw.slice();
      waiting.set(key, {
        key,
        from,
        to,
        receivedAt: new Date(),
        ...(auth && { auth }),
        raw: async () => stored.slice(),
      });
      return key;
    },
    emit(event) {
      events.set(event.id, event);
    },
    inbound: {
      async pull(max) {
        if (faults.pullThrows) throw new Error('pull failed');
        const pending = [...waiting.values()];
        const batch = faults.duplicatePulls ? pending.flatMap((m) => [m, m]) : pending;
        return batch.slice(0, max);
      },
      async ack(m) {
        if (faults.ackThrows) throw new Error('acknowledge failed');
        waiting.delete(m.key);
      },
    },
    events: {
      async pull(max) {
        return [...events.values()].slice(0, max);
      },
      async ack(event) {
        events.delete(event.id);
      },
    },
    outbound: {
      async send({ from, recipients, mime }) {
        if (faults.delayMs) await sleep(faults.delayMs);
        if (faults.send === 'refused') {
          return { kind: 'refused', code: 'fake', reason: 'refused by the fake provider' };
        }
        if (faults.send === 'retry') return { kind: 'retry', reason: 'the fake provider is busy' };
        sent.push({ from, recipients: [...recipients], mime: mime.slice() });
        if (faults.send === 'unknown-after-accept') {
          return { kind: 'unknown', reason: 'the answer was lost' };
        }
        return {
          kind: 'accepted',
          providerMessageId: `fake-${sent.length}`,
          recipients: recipients.map((address) => ({ address, state: 'queued' })),
        };
      },
    },
  };
}
