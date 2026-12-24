/**
 * The mail door. Cloudflare hands it each mail that is routed to it, and it keeps the bytes as
 * they came in a bucket the app fetches from. It never refuses one: whatever is routed here is
 * kept, and when keeping fails the sender is told to try again.
 */
import { EmailMessage } from 'cloudflare:email';
import {
  POKE_HEADER,
  PREFIX,
  pokeSignature,
  WORKER_VERSION,
  writtenAddress,
} from '@jodmai/providers/cloudflare/wire';

export type Env = {
  BUCKET: R2Bucket;
  /** Set both to have the app told at once that mail has come. */
  POKE_URL?: string;
  POKE_SECRET?: string;
  /** Set all three to be written to when mail waits too long. */
  ALERT?: SendEmail;
  ALERT_TO?: string;
  ALERT_FROM?: string;
};

const STALE_MS = 30 * 60_000;
const QUIET_MS = 6 * 60 * 60_000;
/** An empty object whose time of upload is when the last alert went. */
const ALERTED = 'state/alerted';

export default {
  async email(message, env, ctx) {
    const key = `${PREFIX.inbound}${Date.now()}-${crypto.randomUUID()}.eml`;
    try {
      // The bucket has to know the length before the first byte.
      const raw = message.raw.pipeThrough(new FixedLengthStream(message.rawSize));
      await env.BUCKET.put(key, raw, {
        customMetadata: {
          from: writtenAddress(message.from),
          to: writtenAddress(message.to),
          v: WORKER_VERSION,
        },
      });
    } catch (error) {
      // A stream that ran past its length leaves what fitted: the app must not take that for a mail.
      await env.BUCKET.delete(key).catch(() => {});
      throw error;
    }
    // The mail is safe now. Telling the app only saves it the wait for its next look.
    ctx.waitUntil(poke(env));
  },

  /** What the provider says became of mail that was sent, kept for the app to read. */
  async queue(batch, env) {
    await Promise.all(
      batch.messages.map(async (message) => {
        try {
          await env.BUCKET.put(`${PREFIX.events}${message.id}.json`, JSON.stringify(message.body));
          message.ack();
        } catch {
          message.retry({ delaySeconds: Math.min(60 * message.attempts, 3600) });
        }
      }),
    );
  },

  /** The app cannot report that it is down, so this looks for mail it has not taken. */
  async scheduled({ scheduledTime }, env) {
    const { ALERT, ALERT_TO, ALERT_FROM } = env;
    if (!ALERT || !ALERT_TO || !ALERT_FROM) return;
    // Keys begin with the time of arrival, so the first listed has waited longest.
    const [oldest] = (await env.BUCKET.list({ prefix: PREFIX.inbound, limit: 1 })).objects;
    if (!oldest || scheduledTime - oldest.uploaded.getTime() < STALE_MS) {
      // Nothing is overdue, so the next wait is a new one, to be told of at once.
      await env.BUCKET.delete(ALERTED);
      return;
    }
    const last = await env.BUCKET.head(ALERTED);
    if (last && scheduledTime - last.uploaded.getTime() < QUIET_MS) return;
    const text = notice(ALERT_FROM, ALERT_TO, oldest.uploaded, new Date(scheduledTime));
    await ALERT.send(new EmailMessage(ALERT_FROM, ALERT_TO, text));
    await env.BUCKET.put(ALERTED, '');
  },

  /** Nothing here is for the web. */
  fetch: () => new Response(null, { status: 404 }),
} satisfies ExportedHandler<Env>;

async function poke({ POKE_URL, POKE_SECRET }: Env): Promise<void> {
  if (!POKE_URL || !POKE_SECRET) return;
  const t = Math.floor(Date.now() / 1000);
  const n = crypto.randomUUID();
  try {
    const v1 = await pokeSignature(POKE_SECRET, t, n, '');
    await fetch(POKE_URL, {
      method: 'POST',
      headers: { [POKE_HEADER]: `t=${t},n=${n},v1=${v1}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // The app looks for itself every half minute.
    console.warn('the app could not be told that mail has come');
  }
}

/** The alert as a message. It says nothing of any mail but since when one has waited. */
const notice = (from: string, to: string, since: Date, now: Date) =>
  [
    `From: Jodmai <${from}>`,
    `To: <${to}>`,
    'Subject: Jodmai: mail is waiting',
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${from.slice(from.lastIndexOf('@') + 1)}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    `Mail has been waiting since ${since.toISOString()}, and the app has not taken it.`,
    'It is safe in the bucket. Check that the app is running and can reach the bucket.',
    '',
  ].join('\r\n');
