/** The other side of the loop: it sends with the app's own sender and reads what arrives. */
import { randomUUID } from 'node:crypto';
import { parseMail } from '../../../packages/core/src/mime.ts';
import type { ParsedMail } from '../../../packages/core/src/types.ts';
import { cloudflareOutbound } from '../../../packages/providers/src/cloudflare/outbound.ts';
import { s3Client, s3ObjectStore } from '../../../packages/providers/src/object-store.ts';
import type { SendResult } from '../../../packages/providers/src/types.ts';
import { buildMime, type OutgoingFile } from '../../../packages/server/src/outbox/mime.ts';
import { settings } from './settings.ts';

const { bucket, prefix, ...access } = settings.peerBucket;
const store = s3ObjectStore(s3Client({ region: 'auto', ...access }), bucket);

export const sender = (token = settings.peerToken) =>
  cloudflareOutbound({
    accountId: settings.account,
    sendToken: token,
    ...(settings.apiUrl && { apiUrl: settings.apiUrl }),
  });

export type Written = {
  subject: string;
  text: string;
  name?: string;
  html?: string;
  files?: OutgoingFile[];
  inReplyTo?: string;
  references?: string[];
  /** Written into the header as it is, however long. */
  referencesHeader?: string;
  from?: string;
};

export type Gone = { result: SendResult; bytes: Uint8Array };

export async function send(mail: Written, token?: string): Promise<Gone> {
  const built = await buildMime({
    messageId: `${randomUUID()}@${settings.peer.split('@')[1]}`,
    date: new Date(),
    from: { address: mail.from ?? settings.peer, ...(mail.name && { name: mail.name }) },
    to: [{ address: settings.me }],
    cc: [],
    bcc: [],
    subject: mail.subject,
    text: mail.text,
    html: mail.html ?? null,
    inReplyTo: mail.inReplyTo ?? null,
    references: mail.references ?? [],
    files: mail.files ?? [],
  });
  let bytes = built.wire;
  if (mail.referencesHeader) {
    const written = new TextDecoder().decode(bytes);
    bytes = new TextEncoder().encode(`References: ${mail.referencesHeader}\r\n${written}`);
  }
  const result = await sender(token).send({
    from: built.from,
    recipients: built.recipients,
    mime: bytes,
  });
  return { result, bytes };
}

export type Arrival = {
  key: string;
  to: string;
  raw: Uint8Array;
  mail: ParsedMail;
  taken: boolean;
};

/** Mail kept before this run began is left unread: the other side names each by its time. */
const SINCE = Date.now() - 10 * 60_000;
const keptAt = (key: string) => Number(key.slice(key.lastIndexOf('/') + 1).split('-')[0]);

/** Everything the other side holds under this subject, turned away or taken. */
export async function arrivals(subject: string): Promise<Arrival[]> {
  const found: Arrival[] = [];
  for (const folder of ['inbound', 'failed']) {
    for (const { key } of await store.list(`${prefix}${folder}/`, Number.MAX_SAFE_INTEGER)) {
      if (keptAt(key) < SINCE) continue;
      const object = await store.get(key);
      if (!object) continue;
      const mail = await parseMail(object.bytes, { trustedAuthServId: 'mx.cloudflare.net' });
      if (mail.subject !== subject) continue;
      const taken = folder === 'inbound';
      found.push({ key, to: (object.meta.to ?? '').toLowerCase(), raw: object.bytes, mail, taken });
    }
  }
  return found;
}
