import { isIP, isIPv6 } from 'node:net';
import type { Context } from 'hono';
import type { Deps } from '../deps.ts';
import type { Env } from './env.ts';

/**
 * The address attempts are counted against. A header is believed only on a connection from the
 * configured proxy, which appends the address it saw: whatever stands before that came from the
 * client.
 */
export function clientAddresses({ config, log }: Deps): (c: Context<Env>) => string {
  let warned = false;
  return (c) => {
    const peer = c.env?.incoming?.socket.remoteAddress ?? 'unknown';
    const proxy = config.trustedProxy;
    if (proxy && isIP(peer) && proxy.peers.check(peer, isIPv6(peer) ? 'ipv6' : 'ipv4')) {
      return c.req.header(proxy.header)?.split(',').at(-1)?.trim() || peer;
    }
    if (!proxy && !warned && c.req.header('x-forwarded-for')) {
      warned = true;
      log.info(
        'requests carry X-Forwarded-For: behind a proxy, set TRUSTED_PROXY and ' +
          'TRUSTED_PROXY_HEADER, or all clients share one attempt limit',
      );
    }
    return peer;
  };
}
