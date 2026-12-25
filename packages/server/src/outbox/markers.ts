/**
 * A note in the mail bucket beside a send, written before the provider hears of the mail and
 * when it is undone. A database put back from a backup does not know what happened after the
 * backup was made; the bucket does, and nothing goes twice.
 */
import type { ObjectStore } from '@jodmai/providers/types';

export type Marker = 'sending' | 'cancelled';

export type SendMarkers = {
  read(outboxId: string): Promise<Marker | null>;
  write(outboxId: string, marker: Marker, at: Date): Promise<void>;
  remove(outboxId: string): Promise<void>;
};

const key = (outboxId: string) => `outbox/${outboxId}`;

export const sendMarkers = (store: ObjectStore): SendMarkers => ({
  async read(outboxId) {
    const found = await store.get(key(outboxId));
    if (!found) return null;
    // Whatever else stands there says that something was done: it is not sent then.
    return new TextDecoder().decode(found.bytes).startsWith('cancelled') ? 'cancelled' : 'sending';
  },
  write: (outboxId, marker, at) =>
    store.put(key(outboxId), new TextEncoder().encode(`${marker} ${at.toISOString()}\n`)),
  remove: (outboxId) => store.delete(key(outboxId)),
});
