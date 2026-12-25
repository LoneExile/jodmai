/**
 * Cloudflare, as much of it as the loop needs: Email Sending, the routing that hands a mail to
 * a Worker, the bucket, the retries and the delivery events. The two Workers are the real ones.
 */
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { type Handed, startBucket } from '../bucket.ts';
import { settings } from './settings.ts';

// What only the Workers runtime has.
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'cloudflare:email'
      ? { url: 'data:text/javascript,export class EmailMessage {}', shortCircuit: true }
      : next(specifier, context),
});
Object.assign(globalThis, {
  FixedLengthStream: class extends TransformStream<Uint8Array, Uint8Array> {
    constructor(length: number) {
      let seen = 0;
      super({
        transform(chunk, controller) {
          seen += chunk.byteLength;
          controller.enqueue(chunk);
        },
        flush() {
          if (seen !== length) throw new TypeError(`${seen} bytes, not ${length}`);
        },
      });
    }
  },
});

// Loaded by name at run time: the hooks above must stand first, and the product Worker's types
// are those of another runtime.
const at = (path: string) => import(new URL(path, import.meta.url).href);
const product = (await at('../../../packages/worker/src/index.ts')).default;
const other = (await at('./peer-worker.ts')).default;

const PORT = Number(new URL(settings.apiUrl as string).port);
const bucketUrl = `http://127.0.0.1:${PORT}/${process.env.MAIL_BUCKET}`;
const written = new Map<string, Date>();

/** The bucket as a Worker sees it, on the same objects the S3 side serves. */
const BUCKET = {
  async head(key: string) {
    const uploaded = written.get(key);
    return uploaded ? { uploaded } : null;
  },
  async put(key: string, value: ReadableStream | string, options?: { customMetadata?: object }) {
    const body = new Uint8Array(await new Response(value).arrayBuffer());
    const headers = Object.entries(options?.customMetadata ?? {}).map(
      ([name, text]) => [`x-amz-meta-${name}`, String(text)] as [string, string],
    );
    const path = key.split('/').map(encodeURIComponent).join('/');
    await fetch(`${bucketUrl}/${path}`, { method: 'PUT', headers, body });
    written.set(key, new Date());
  },
  async delete(key: string) {
    await fetch(`${bucketUrl}/${key}`, { method: 'DELETE' });
  },
};
const peerEnv = {
  BUCKET,
  PREFIX: settings.peerBucket.prefix,
  BOUNCE_ADDRESS: settings.bounce,
  DEFER_ADDRESS: settings.defer,
  DEFER_MINUTES: String(settings.retryMs / 60_000),
};
const context = { waitUntil: (work: Promise<unknown>) => void work.catch(() => {}) };

const domain = settings.me.split('@')[1] as string;
type Outcome = 'delivered' | 'bounced' | 'deferred';

/** One try of one recipient, as routing hands it to the Worker of its address. */
async function hand(from: string, to: string, text: string): Promise<Outcome> {
  const hop = `Received: from send.stand-in by mx.cloudflare.net; ${new Date().toUTCString()}; ${randomUUID()}`;
  const author = /^from:.*?@([\w.-]+)/im.exec(text)?.[1] ?? domain;
  const verdicts = `Authentication-Results: mx.cloudflare.net; spf=pass smtp.mailfrom=bounce@${domain}; dkim=pass header.d=${domain}; dmarc=pass header.from=${author}`;
  const bytes = new TextEncoder().encode(`${hop}\r\n${verdicts}\r\n${text}`);
  const headers = new Headers();
  for (const line of text.slice(0, text.indexOf('\r\n\r\n')).split(/\r\n(?![ \t])/)) {
    const [, name, value] = /^([!-9;-~]+):\s*([\s\S]*)$/.exec(line) ?? [];
    // Headers beyond Latin-1 are not what either Worker asks for.
    if (name && /^[^\u0100-\uffff]*$/.test(value as string)) {
      headers.append(name, (value as string).replace(/\r\n/g, ''));
    }
  }
  let rejected = false;
  const mail = {
    from,
    to,
    headers,
    rawSize: bytes.length,
    raw: new Blob([bytes]).stream(),
    setReject: () => {
      rejected = true;
    },
  };
  try {
    await (to === settings.me
      ? product.email(mail, { BUCKET }, context)
      : other.email(mail, peerEnv));
  } catch {
    return 'deferred';
  }
  return rejected ? 'bounced' : 'delivered';
}

type Sent = { id: string; from: string; subject: string };

/** The provider's word on a mail of the app's, through the queue the product Worker takes. */
async function tell(sent: Sent, recipient: string, outcome: Outcome) {
  if (!settings.events || sent.from !== settings.me) return;
  const body = {
    type: `cf.email.sending.message.${outcome}`,
    source: { type: 'email.sending', domain },
    payload: {
      eventId: randomUUID(),
      messageId: sent.id,
      sender: sent.from,
      recipient,
      subject: sent.subject,
      ...(outcome === 'bounced' && { bounce: { reason: '550 5.1.1 no such mailbox' } }),
    },
    metadata: { eventTimestamp: new Date().toISOString() },
  };
  await product.queue(
    { messages: [{ id: randomUUID(), body, attempts: 1, ack() {}, retry() {} }] },
    { BUCKET },
  );
}

/** Routing tries again what a Worker did not take, a few times over. */
async function route(sent: Sent, to: string, text: string, tries = 0): Promise<void> {
  const outcome = await hand(sent.from, to, text);
  await tell(sent, to, outcome);
  if (outcome === 'deferred' && tries < 3) {
    setTimeout(() => void route(sent, to, text, tries + 1), settings.retryMs / 2 + 1000);
  }
}

const refused = (status: number, code: number) => ({
  status,
  body: { success: false, errors: [{ code }] },
});

async function sending(mail: Handed, authorization: string) {
  const tokens = [process.env.MAIL_SEND_TOKEN, settings.peerToken];
  if (!tokens.includes(authorization.replace(/^Bearer /, ''))) return refused(401, 10101);
  if (!mail.from.endsWith(`@${domain}`)) return refused(403, 10204);
  // As the provider does: the Message-ID is its own, whatever the mail said.
  const id = `<${randomUUID()}@${domain}>`;
  const end = mail.mime_message.indexOf('\r\n\r\n');
  const head = mail.mime_message.slice(0, end).replace(/^message-id:.*(\r\n[ \t].*)*\r\n/gim, '');
  const text = `Message-ID: ${id}\r\n${head}${mail.mime_message.slice(end)}`;
  const sent = { id, from: mail.from, subject: /^subject: (.*)$/im.exec(head)?.[1] ?? '' };
  // Answered first, as the real one is: what became of each comes later.
  setTimeout(() => {
    for (const to of mail.recipients) void route(sent, to.toLowerCase(), text);
  }, 200);
  return {
    status: 200,
    body: {
      success: true,
      result: {
        message_id: id,
        delivered: [],
        queued: mail.recipients,
        permanent_bounces: [],
        suppressed_recipients: [],
      },
    },
  };
}

await startBucket(PORT, sending);
