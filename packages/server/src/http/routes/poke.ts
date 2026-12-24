/**
 * `POST /api/poke`: the Worker's word that mail is waiting. It only hurries the next look, and
 * only a holder of the secret can say it, once, within a few minutes of signing it.
 */
import { timingSafeEqual } from 'node:crypto';
import { POKE_HEADER, pokeSignature } from '@jodmai/providers/cloudflare/wire';
import type { Context } from 'hono';
import type { PullStatus } from '../../ingest/puller.ts';

const WINDOW_S = 300;
const SIGNED = /^t=([1-9]\d{0,11}),n=([\w-]{8,64}),v1=([0-9a-f]{64})$/;

export function poked(secret: string, pull: PullStatus) {
  /** Nonces already used, each until its time has passed out of the window. */
  const used = new Map<string, number>();
  const refused = (c: Context) => c.json({ error: 'not a poke of ours' }, 401);

  return async (c: Context) => {
    const [, t, n, v1] = SIGNED.exec(c.req.header(POKE_HEADER) ?? '') ?? [];
    const now = Math.floor(pull.clock().getTime() / 1000);
    if (!t || !n || !v1 || Math.abs(now - Number(t)) > WINDOW_S) return refused(c);
    const expected = await pokeSignature(secret, Number(t), n, await c.req.text());
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(v1)) || used.has(n)) return refused(c);
    for (const [nonce, until] of used) if (until < now) used.delete(nonce);
    used.set(n, Number(t) + WINDOW_S);
    pull.poke();
    return c.body(null, 204);
  };
}
