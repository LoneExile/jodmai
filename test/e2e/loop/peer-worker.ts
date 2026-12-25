/**
 * The other side of the mail loop: a Worker for the addresses Jodmai's mail is sent to. It
 * keeps what arrives in the bucket under `PREFIX`, refuses `BOUNCE_ADDRESS`, and turns
 * `DEFER_ADDRESS` away for `DEFER_MINUTES` after a mail's first try, keeping every try.
 * No imports: it is uploaded as it is, without its types.
 *
 *   <PREFIX>inbound/<milliseconds>-<uuid>.eml   taken
 *   <PREFIX>failed/<milliseconds>-<uuid>.eml    kept, then turned away
 *   <PREFIX>first/<sha256 of sender and Message-ID>   when a mail was first tried
 *
 * Beside each mail: its envelope, `from` and `to`, and `rawsize`.
 */
type Mail = {
  from: string;
  to: string;
  headers: Headers;
  raw: ReadableStream<Uint8Array>;
  rawSize: number;
  setReject(reason: string): void;
};
type Env = {
  BUCKET: {
    head(key: string): Promise<{ uploaded: Date } | null>;
    put(
      key: string,
      value: ReadableStream | string,
      options?: { customMetadata: Record<string, string> },
    ): Promise<unknown>;
  };
  PREFIX: string;
  BOUNCE_ADDRESS: string;
  DEFER_ADDRESS: string;
  DEFER_MINUTES?: string;
};
declare const FixedLengthStream: new (length: number) => TransformStream<Uint8Array, Uint8Array>;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function turnedAway(mail: Mail, env: Env): Promise<boolean> {
  if (!same(mail.to, env.DEFER_ADDRESS)) return false;
  const who = `${mail.from}\n${mail.headers.get('message-id') ?? ''}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(who));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'));
  const key = `${env.PREFIX}first/${hex.join('')}`;
  const first = await env.BUCKET.head(key);
  if (!first) await env.BUCKET.put(key, '');
  const wait = Number(env.DEFER_MINUTES ?? 30) * 60_000;
  return !first || Date.now() - first.uploaded.getTime() < wait;
}

export default {
  async email(mail: Mail, env: Env): Promise<void> {
    if (same(mail.to, env.BOUNCE_ADDRESS)) {
      mail.setReject('550 5.1.1 no such mailbox');
      return;
    }
    const failing = await turnedAway(mail, env);
    const folder = failing ? 'failed' : 'inbound';
    await env.BUCKET.put(
      `${env.PREFIX}${folder}/${Date.now()}-${crypto.randomUUID()}.eml`,
      mail.raw.pipeThrough(new FixedLengthStream(mail.rawSize)),
      { customMetadata: { from: mail.from, to: mail.to, rawsize: String(mail.rawSize) } },
    );
    if (failing) throw new Error('turned away on purpose');
  },
};
