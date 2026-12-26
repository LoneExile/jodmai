/**
 * A picture fetched for a mail that shows it, from the server, so that its sender learns
 * neither who reads it nor where from. Only public addresses, each redirect checked again,
 * with a size and a time it must keep within, and only kinds of picture that cannot act.
 */
import { getPinned, type Request } from './pinned-request.ts';
import { NotPublicError, type Resolve, resolvePublic } from './public-address.ts';

const MAX_BYTES = 10 * 1024 * 1024;
const DEADLINE_MS = 10_000;
const MOST_REDIRECTS = 5;

export class PictureError extends Error {
  override name = 'PictureError';
}

export type Picture = { type: string; bytes: Buffer };
export type Fetching = {
  resolve?: Resolve;
  request?: Request;
  maxBytes?: number;
  deadlineMs?: number;
};

const starts = (bytes: Buffer, text: string, at = 0) =>
  bytes.subarray(at, at + text.length).toString('latin1') === text;

/** The kind its first bytes say it is, whatever it was called: a raster picture, or null. */
function kind(bytes: Buffer): string | null {
  if (starts(bytes, '\x89PNG')) return 'image/png';
  if (starts(bytes, '\xff\xd8\xff')) return 'image/jpeg';
  if (starts(bytes, 'GIF8')) return 'image/gif';
  if (starts(bytes, 'RIFF') && starts(bytes, 'WEBP', 8)) return 'image/webp';
  if (starts(bytes, 'ftyp', 4) && (starts(bytes, 'avif', 8) || starts(bytes, 'avis', 8))) {
    return 'image/avif';
  }
  if (starts(bytes, 'BM')) return 'image/bmp';
  return null;
}

/** `work`, given up when the signal says so: looking a name up takes no signal of its own. */
function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((done, failed) => {
    const late = () => failed(signal.reason);
    signal.addEventListener('abort', late, { once: true });
    work.then(done, failed).finally(() => signal.removeEventListener('abort', late));
    if (signal.aborted) late();
  });
}

/** @throws {NotPublicError} or {PictureError}; a failure of the network as its own error. */
export async function fetchPicture(
  address: string,
  {
    resolve = resolvePublic,
    request,
    maxBytes = MAX_BYTES,
    deadlineMs = DEADLINE_MS,
  }: Fetching = {},
): Promise<Picture> {
  const signal = AbortSignal.timeout(deadlineMs);
  let url = new URL(address);
  for (let hop = 0; hop <= MOST_REDIRECTS; hop++) {
    const pinned = await within(resolve(url, ['http:', 'https:']), signal);
    const headers = { accept: 'image/*', 'user-agent': 'Mozilla/5.0' };
    const got = await getPinned(url, pinned, { headers, maxBytes, signal }, request);
    const next = got.headers.location;
    if (got.status >= 300 && got.status < 400 && next) {
      url = new URL(next, url);
      continue;
    }
    if (got.status !== 200) throw new PictureError(`answered ${got.status}`);
    const type = kind(got.body);
    if (!type) throw new PictureError('not a picture that may be shown');
    return { type, bytes: got.body };
  }
  throw new PictureError('too many redirects');
}

export { NotPublicError };
