/**
 * The addresses of the server's own picture proxy. Only those it signed are served: it
 * fetches nothing somebody else chose, and for nobody but the one it signed for.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

const LIFETIME_MS = 24 * 60 * 60_000;

const signature = (key: Uint8Array, ownerId: string, until: number, url: string) =>
  createHmac('sha256', key).update(`picture\n${ownerId}\n${until}\n${url}`).digest('base64url');

/** The path at which the proxy serves `source` to this owner, for a day. */
export function pictureLink(key: Uint8Array, ownerId: string, source: string, now: Date): string {
  // One written without a scheme is fetched over TLS.
  const url = source.startsWith('//') ? `https:${source}` : source;
  const until = now.getTime() + LIFETIME_MS;
  const s = signature(key, ownerId, until, url);
  return `/api/image?${new URLSearchParams({ u: url, e: String(until), s })}`;
}

export function isSigned(
  key: Uint8Array,
  ownerId: string,
  { u, e, s }: { u: string; e: string; s: string },
  now: Date,
): boolean {
  const until = Number(e);
  if (!Number.isSafeInteger(until) || until < now.getTime()) return false;
  const made = Buffer.from(signature(key, ownerId, until, u));
  const given = Buffer.from(s);
  return made.length === given.length && timingSafeEqual(made, given);
}
