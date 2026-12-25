/**
 * One push to one device. The subscription's address comes from the browser, so it is
 * resolved here, checked to be public and connected to as resolved; redirects are not
 * followed.
 */
import { generateRequestDetails } from 'web-push';
import { type Request, sendPinned } from '../net/pinned-request.ts';
import { type Resolve, resolvePublic } from '../net/public-address.ts';
import type { VapidKeys } from './keys.ts';

export type Device = { endpoint: string; p256dh: string; auth: string };
/** The push service's HTTP status. */
export type PushSend = (device: Device, payload: string) => Promise<number>;

const LIFETIME_S = 3 * 24 * 60 * 60;

export function pushSender(
  keys: VapidKeys,
  appUrl: URL,
  { resolve = resolvePublic, request, protocols = ['https:'] } = {} as {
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
    const { method, headers, body } = made;
    return sendPinned(url, pinned, { method, headers, body }, request);
  };
}
