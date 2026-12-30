/**
 * Arrived mail as the Worker leaves it in the bucket: waiting under `inbound/`, and once
 * taken, kept under `done/` until the bucket's own rule removes it.
 */
import type { HeaderField } from '@jodmai/core/spam';
import type { Inbound, InboundSource, ObjectStore } from '../types.ts';
import { PREFIX, readAddress } from './wire.ts';

/** The receiving server whose `Authentication-Results` can be believed on mail that came so. */
export const AUTH_SERV_ID = 'mx.cloudflare.net';

/**
 * The lines Cloudflare writes at the very top of what it hands on, in its order: seen so in
 * each of seven real mails, the score in six. Below them come the sender's own.
 */
const WRITTEN = [
  'received',
  'arc-seal',
  'arc-message-signature',
  'arc-authentication-results',
  'received-spf',
  'authentication-results',
];
const SCORE = 'x-cf-spamh-score';

const serverOf = (value: string): string =>
  (value.split(';')[0] ?? '').trim().split(/\s/)[0]?.toLowerCase() ?? '';

/**
 * What Cloudflare's own lines say of a mail, for the spam filter. Null unless the mail starts
 * exactly as Cloudflare writes it: then nothing in its headers is taken for Cloudflare's. A
 * score is read only in the one place after its verdicts. When Cloudflare gives none, a sender
 * can put his own there; it can only count against him, as a low one changes nothing.
 */
export function cloudflareChecks(fields: HeaderField[]): { score: number | null } | null {
  if (!WRITTEN.every((name, i) => fields[i]?.name === name)) return null;
  const sealed = (fields[3]?.value ?? '').replace(/^i\s*=\s*\d+\s*;\s*/i, '');
  const verdicts = fields[5]?.value ?? '';
  if (serverOf(sealed) !== AUTH_SERV_ID || serverOf(verdicts) !== AUTH_SERV_ID) return null;
  const next = fields[WRITTEN.length];
  const score = next?.name === SCORE && /^[0-5]$/.test(next.value) ? Number(next.value) : null;
  return { score };
}

/** More than a month of one person's mail. */
const MOST_KEPT = 100_000;
/** Envelopes asked for at once: more would leave requests waiting for a connection too long. */
const AT_ONCE = 20;
/** Keys begin with the time the Worker took the mail, in milliseconds. */
const TAKEN = /^(\d{13})-/;

export function cloudflareInbound(store: ObjectStore): InboundSource {
  async function bytes(path: string) {
    const object = await store.get(path);
    if (!object) throw new Error(`object ${path} is gone`);
    return object.bytes;
  }

  async function open(prefix: string, key: string): Promise<Inbound> {
    const path = prefix + key;
    const taken = TAKEN.exec(key)?.[1];
    const arrived = { key, receivedAt: taken ? new Date(Number(taken)) : new Date() };
    try {
      const meta = await store.head(path);
      if (!meta) throw new Error(`object ${path} is gone`);
      return {
        ...arrived,
        from: readAddress(meta.from ?? ''),
        to: readAddress(meta.to ?? ''),
        ...(meta.v && { workerVersion: meta.v }),
        raw: () => bytes(path),
      };
    } catch (error) {
      // Without its envelope it must not be taken in, and it must not hold up the others:
      // it is handed on as one whose bytes cannot be had.
      return { ...arrived, from: '', to: '', raw: () => Promise.reject(error) };
    }
  }

  const under = async (prefix: string, max: number) =>
    (await store.list(prefix, max)).map(({ key }) => key.slice(prefix.length)).filter(Boolean);

  return {
    async pull(max) {
      const keys = await under(PREFIX.inbound, max);
      const messages: Inbound[] = [];
      for (let at = 0; at < keys.length; at += AT_ONCE) {
        const some = keys.slice(at, at + AT_ONCE);
        messages.push(...(await Promise.all(some.map((key) => open(PREFIX.inbound, key)))));
      }
      return messages;
    },
    async ack({ key }) {
      try {
        await store.move(PREFIX.inbound + key, PREFIX.done + key);
      } catch (error) {
        // Already moved: an acknowledgement that went through and was not heard.
        const moved =
          !(await store.head(PREFIX.inbound + key)) && (await store.head(PREFIX.done + key));
        if (!moved) throw error;
      }
    },
    async kept() {
      const keys = await under(PREFIX.done, MOST_KEPT);
      return keys.map((key) => ({ key, open: () => open(PREFIX.done, key) }));
    },
  };
}
