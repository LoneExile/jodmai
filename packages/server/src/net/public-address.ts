/**
 * Addresses the server may be sent to by somebody else's URL: public ones only, so that no
 * URL reaches the server's own network. The answer is what to connect to, not the name.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

export class NotPublicError extends Error {
  override name = 'NotPublicError';
}

export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  const parsed = ipaddr.parse(address);
  // Of IPv6 only global unicast (first bits 001) is public, less its special blocks.
  if (parsed instanceof ipaddr.IPv6 && (parsed.parts[0] as number) >>> 13 !== 1) return false;
  return parsed.range() === 'unicast';
}

export type Pinned = { address: string; family: number };
export type Resolve = (url: URL, protocols: string[]) => Promise<Pinned>;

type Lookup = (host: string) => Promise<Pinned[]>;
const all: Lookup = (host) => lookup(host, { all: true, order: 'verbatim' });

/** Every answer must be public: a name that also points inward is not to be trusted. */
export async function resolvePublic(
  url: URL,
  protocols: string[],
  find: Lookup = all,
): Promise<Pinned> {
  if (!protocols.includes(url.protocol) || url.username || url.password) {
    throw new NotPublicError('not an address to be sent to');
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await find(host);
  if (found.length === 0 || !found.every(({ address }) => isPublicAddress(address))) {
    throw new NotPublicError(`${host} is not a public address`);
  }
  return found[0] as Pinned;
}
