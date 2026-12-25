/**
 * One request to an address already checked: the name is not looked up again, so it cannot
 * point inward by now, and a redirect is not followed.
 */
import type { ClientRequest, IncomingMessage, OutgoingHttpHeaders } from 'node:http';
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
        response.resume();
        done(response.statusCode ?? 0);
      },
    );
    out.on('timeout', () => out.destroy(new Error('the other end did not answer')));
    out.on('error', failed);
    out.end(sent.body);
  });
}
