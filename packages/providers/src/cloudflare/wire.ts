/**
 * What the mail door (the Worker at Cloudflare) and the app agree on. Both import this, so that
 * neither drifts from the other. Only what both runtimes have: no Node and no Worker types.
 */

/** Goes up when the Worker changes in a way the app has to know of. */
export const WORKER_VERSION = '1';

export const PREFIX = { inbound: 'inbound/', done: 'done/', events: 'events/' } as const;

/** Beside each mail: its envelope, and which Worker wrote it. */
export type EnvelopeMeta = { from: string; to: string; v: string };

/** The longest address mail allows; storage keeps only so much beside an object. */
const MAX_ADDRESS = 320;

/** Storage takes printable ASCII beside an object, so anything else is percent-encoded. */
export const writtenAddress = (address: string): string =>
  address
    .slice(0, MAX_ADDRESS)
    .toWellFormed()
    .replace(/[^ -$&-~]/gu, (character) => encodeURIComponent(character));

export function readAddress(written: string): string {
  try {
    return decodeURIComponent(written);
  } catch {
    return written;
  }
}

/** The header of the poke by which the Worker says that mail is waiting. */
export const POKE_HEADER = 'jodmai-signature';

/** HMAC-SHA256 of `t.n.body` as hex, `t` being seconds since 1970 and `n` a nonce. */
export async function pokeSignature(
  secret: string,
  t: number,
  n: string,
  body: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signed = await crypto.subtle.sign('HMAC', key, encoder.encode(`${t}.${n}.${body}`));
  return Array.from(new Uint8Array(signed), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
