/** Cloudflare as the app's mail provider: the Worker's bucket in, Email Sending out. */
import type { ObjectStore, Provider } from '../types.ts';
import { cloudflareEvents } from './events.ts';
import { AUTH_SERV_ID, cloudflareInbound } from './inbound.ts';
import { type CloudflareAccount, cloudflareOutbound } from './outbound.ts';
import { PREFIX } from './wire.ts';

export type { CloudflareAccount } from './outbound.ts';

const MOST_BYTES = 25 * 1024 * 1024;

export function cloudflareProvider({
  store,
  ...account
}: CloudflareAccount & { store: ObjectStore }): Provider {
  return {
    id: 'cloudflare',
    async capabilities() {
      return {
        maxInboundBytes: MOST_BYTES,
        maxOutboundBytes: MOST_BYTES,
        maxRecipients: 50,
        verifiedRecipientsOnly: false,
        events: true,
        trustedAuthServId: AUTH_SERV_ID,
      };
    },
    inbound: cloudflareInbound(store),
    outbound: cloudflareOutbound(account),
    events: cloudflareEvents(store),
    async diagnose() {
      try {
        await store.list(PREFIX.inbound, 1);
        return [{ id: 'bucket', ok: true, detail: 'the mail bucket answers' }];
      } catch {
        return [{ id: 'bucket', ok: false, detail: 'the mail bucket cannot be reached' }];
      }
    },
  };
}
