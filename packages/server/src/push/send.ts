/**
 * One push to one device. The subscription's address comes from the browser, so it is
 * resolved here, checked to be public and connected to as resolved; redirects are not
 * followed.
 */
import type { ClientRequest, IncomingMessage } from 'node:http';
import { request as overTls, type RequestOptions } from 'node:https';
import { generateRequestDetails } from 'web-push';
import { type Resolve, resolvePublic } from '../net/public-address.ts';
import type { VapidKeys } from './keys.ts';

export type Device = { endpoint: string; p256dh: string; auth: string };
/** The push service's HTTP status. */
export type PushSend = (device: Device, payload: string) => Promise<number>;

const LIFETIME_S = 3 * 24 * 60 * 60;
const TIMEOUT_MS = 10_000;

type Request = (
  url: URL,
  options: RequestOptions,
  answered: (response: IncomingMessage) => void,
) => ClientRequest;

export function pushSender(
  keys: VapidKeys,
  appUrl: URL,
  { resolve = resolvePublic, request = overTls as Request, protocols = ['https:'] } = {} as {
    resolve?: Resolve;
    request?: Request;
    protocols?: string[];
  },
): PushSend {
  // Push services want to know whom to write to; an https address or a mailto is taken.
  const subject = appUrl.protocol === 'https:' ? appUrl.origin : 'mailto:jodmai@localhost';
  return async ({ endpoint, p256dh, auth }, payload) => {
    const url = new URL(endpoint);
    const pinned = await resolve(url, protocols);
    const made = generateRequestDetails({ endpoint, keys: { p256dh, auth } }, payload, {
      vapidDetails: { subject, ...keys },
      TTL: LIFETIME_S,
      urgency: 'high',
    });
    return new Promise((done, failed) => {
      const sent = request(
        url,
        {
          method: made.method,
          headers: made.headers,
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
      sent.on('timeout', () => sent.destroy(new Error('the push service did not answer')));
      sent.on('error', failed);
      sent.end(made.body);
    });
  };
}
