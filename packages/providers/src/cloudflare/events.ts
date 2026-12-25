/**
 * What Cloudflare says became of sent mail, as the Worker leaves it in the bucket under
 * `events/`. What cannot be read is set aside under `events-unread/`, to be looked at.
 */
import type { DeliveryEvent, EventSource, ObjectStore } from '../types.ts';
import { PREFIX } from './wire.ts';

const TYPE =
  /^cf\.email\.sending\.message\.(delivered|deferred|bounced|failed|rejected|complained)$/;
const UNREAD = 'events-unread/';

type Said = {
  type?: unknown;
  payload?: {
    eventId?: unknown;
    messageId?: unknown;
    sender?: unknown;
    recipient?: unknown;
    subject?: unknown;
    delivery?: { smtpResponse?: unknown };
    bounce?: { reason?: unknown };
    failure?: { reason?: unknown };
    rejection?: { reason?: unknown; detail?: unknown };
  };
  metadata?: { eventTimestamp?: unknown };
};

/** A string the database takes: the words are the far server's to choose. */
const clean = (value: string) => value.replaceAll('\0', '').toWellFormed();
const text = (value: unknown) =>
  typeof value === 'string' && clean(value) ? clean(value) : undefined;

function readEvent(bytes: Uint8Array): DeliveryEvent | null {
  let said: Said;
  try {
    said = JSON.parse(new TextDecoder().decode(bytes)) as Said;
  } catch {
    return null;
  }
  const type = TYPE.exec(text(said?.type) ?? '')?.[1] as DeliveryEvent['type'] | undefined;
  const { payload } = said ?? {};
  const id = text(payload?.eventId);
  const providerMessageId = text(payload?.messageId);
  const recipient = text(payload?.recipient);
  if (!type || !id || !providerMessageId || !recipient) return null;
  const at = new Date(text(said.metadata?.eventTimestamp) ?? Date.now());
  const from = text(payload?.sender);
  const subject = typeof payload?.subject === 'string' ? clean(payload.subject) : undefined;
  const detail =
    text(payload?.bounce?.reason) ??
    text(payload?.failure?.reason) ??
    text(payload?.rejection?.detail) ??
    text(payload?.rejection?.reason) ??
    text(payload?.delivery?.smtpResponse);
  return {
    id,
    providerMessageId,
    recipient,
    type,
    at: Number.isNaN(at.getTime()) ? new Date() : at,
    ...(from && { from }),
    ...(subject !== undefined && { subject }),
    ...(detail && { detail: detail.slice(0, 500) }),
  };
}

export function cloudflareEvents(store: ObjectStore): EventSource {
  // Where each event handed out lies, until it is acknowledged.
  const keys = new Map<string, string>();
  return {
    async pull(max) {
      const events: DeliveryEvent[] = [];
      for (const { key } of await store.list(PREFIX.events, max)) {
        const object = await store.get(key);
        if (!object) continue;
        const event = readEvent(object.bytes);
        if (!event) {
          await store.move(key, UNREAD + key.slice(PREFIX.events.length));
          continue;
        }
        keys.set(event.id, key);
        events.push(event);
      }
      return events;
    },
    async ack({ id }) {
      const key = keys.get(id);
      if (!key) return;
      await store.delete(key);
      keys.delete(id);
    },
  };
}
