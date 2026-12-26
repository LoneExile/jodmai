/**
 * One request to an address already checked: the name is not looked up again, so it cannot
 * point inward by now, and a redirect is not followed.
 */
import {
  type ClientRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  request as overPlain,
} from 'node:http';
import { request as overTls, type RequestOptions } from 'node:https';
import type { Pinned } from './public-address.ts';

const TIMEOUT_MS = 10_000;

export type Request = (
  url: URL,
  options: RequestOptions,
  answered: (response: IncomingMessage) => void,
) => ClientRequest;

/** The status of the answer; its body is thrown away. */
export function sendPinned(
  url: URL,
  pinned: Pinned,
  sent: { method: string; headers: OutgoingHttpHeaders; body: string | Buffer },
  request: Request = overTls,
): Promise<number> {
  return new Promise((done, failed) => {
    const out = request(
      url,
      {
        method: sent.method,
        headers: sent.headers,
        agent: false,
        timeout: TIMEOUT_MS,
        autoSelectFamily: false,
        lookup: (_host, _options, found) => found(null, pinned.address, pinned.family),
      } as RequestOptions,
      (response) => {
        // Nothing in the answer is read, and the other end may never stop sending it.
        response.destroy();
        done(response.statusCode ?? 0);
      },
    );
    out.on('timeout', () => out.destroy(new Error('the other end did not answer')));
    out.on('error', failed);
    out.end(sent.body);
  });
}

export type Fetched = { status: number; headers: IncomingHttpHeaders; body: Buffer };

/**
 * One GET to an address already checked. A body over `maxBytes` ends it, and so does `signal`;
 * a redirect is answered as it is, for the caller to check before following.
 */
export function getPinned(
  url: URL,
  pinned: Pinned,
  {
    headers,
    maxBytes,
    signal,
  }: { headers: OutgoingHttpHeaders; maxBytes: number; signal: AbortSignal },
  request: Request = url.protocol === 'http:' ? overPlain : overTls,
): Promise<Fetched> {
  return new Promise((done, failed) => {
    const out = request(
      url,
      {
        method: 'GET',
        headers,
        agent: false,
        signal,
        autoSelectFamily: false,
        lookup: (_host, _options, found) => found(null, pinned.address, pinned.family),
      } as RequestOptions,
      (response) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > maxBytes) return out.destroy(new Error('the answer is too large'));
          chunks.push(chunk);
        });
        response.on('error', failed);
        response.on('end', () =>
          done({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    out.on('error', failed);
    out.end();
  });
}
