/**
 * The message as it is stored and as it goes out. Both are built once: what goes on the wire
 * is the stored file without its `Bcc` header.
 */
import { addressKey } from '@jodmai/core/address';
import { fitReferences } from '@jodmai/core/reply';
import type { Addr } from '@jodmai/core/types';
import MailComposer from 'nodemailer/lib/mail-composer';

export class UnsendableAddress extends Error {
  override name = 'UnsendableAddress';
  readonly address: string;
  constructor(address: string) {
    super('this address cannot be sent to');
    this.address = address;
  }
}

export type OutgoingFile = {
  filename: string;
  contentType: string;
  content: Uint8Array;
  /** Set for a picture the HTML shows by `cid:`. */
  contentId?: string | null;
};

export type OutgoingMail = {
  /** Without the angle brackets. */
  messageId: string;
  date: Date;
  from: Addr;
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  subject: string;
  text: string;
  html: string | null;
  inReplyTo: string | null;
  references: string[];
  files: OutgoingFile[];
};

// A dot-atom: what stands before the `@` without quoting, in the ASCII that sending takes.
const LOCAL = /^[\w!#$%&'*+/=?^`{|}~-]+(?:\.[\w!#$%&'*+/=?^`{|}~-]+)*$/;
const DOMAIN = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
const CONTROLS = /[\p{Cc}\u2028\u2029]+/gu;

/** The address as it is written into a header and an envelope; a domain goes as punycode. */
function mailbox(address: string): string {
  const at = address.lastIndexOf('@');
  const local = address.slice(0, at);
  const written = address.slice(at + 1);
  const domain = DOMAIN.test(written) ? written : (addressKey(address).split('@').pop() as string);
  if (at < 1 || address.length > 320 || !LOCAL.test(local) || !DOMAIN.test(domain)) {
    throw new UnsendableAddress(address);
  }
  return `${local}@${domain}`;
}

const oneLine = (value: string) => value.replace(CONTROLS, ' ').trim();

const person = (one: Addr) => ({ name: oneLine(one.name ?? ''), address: mailbox(one.address) });

/** A type that says how a file is built up would be read as part of this message. */
const fileType = (type: string) =>
  /^(?!message\/|multipart\/)[\w.+-]+\/[\w.+-]+$/i.test(type) ? type : 'application/octet-stream';

/**
 * The message without the headers that name who is blind-copied, however its lines end:
 * imported mail is kept as it came.
 */
export function stripBcc(stored: Uint8Array): Uint8Array {
  const bytes = Buffer.from(stored.buffer, stored.byteOffset, stored.byteLength);
  const ends = ['\n\n', '\n\r\n'].map((blank) => bytes.indexOf(blank)).filter((at) => at >= 0);
  const head = bytes.toString('latin1', 0, ends.length ? Math.min(...ends) + 1 : bytes.length);
  const kept = head.replace(/^(?:resent-)?bcc[ \t]*:.*(?:\r?\n)?(?:[ \t].*(?:\r?\n)?)*/gim, '');
  if (kept.length === head.length) return stored;
  return Buffer.concat([Buffer.from(kept, 'latin1'), bytes.subarray(head.length)]);
}

export async function buildMime(m: OutgoingMail): Promise<{
  /** With its `Bcc` header: the record of who it went to. */
  stored: Uint8Array;
  wire: Uint8Array;
  from: string;
  recipients: string[];
}> {
  const [from, to, cc, bcc] = [
    person(m.from),
    m.to.map(person),
    m.cc.map(person),
    m.bcc.map(person),
  ];
  const [answered] = fitReferences(m.inReplyTo ? [m.inReplyTo] : []);
  const references = fitReferences(m.references);
  const node = new MailComposer({
    from,
    to,
    cc,
    bcc,
    subject: oneLine(m.subject),
    messageId: `<${m.messageId}>`,
    date: m.date,
    ...(answered && { inReplyTo: `<${answered}>` }),
    ...(references.length > 0 && { references: references.map((id) => `<${id}>`).join(' ') }),
    text: m.text,
    ...(m.html !== null && { html: m.html }),
    attachments: m.files.map((file) => ({
      filename: file.filename.replace(CONTROLS, ' ').replace(/[/\\]/g, '_'),
      contentType: fileType(file.contentType),
      content: Buffer.from(file.content.buffer, file.content.byteOffset, file.content.byteLength),
      // As it is, byte for byte: a text file keeps its line ends.
      contentTransferEncoding: 'base64',
      ...(file.contentId && { cid: file.contentId.replace(/[^!-;=?-~]/g, '') }),
    })),
    // A body or a header must never make the server read a file or ask a web server.
    disableFileAccess: true,
    disableUrlAccess: true,
  }).compile();
  node.keepBcc = true;
  const stored = await node.build();
  const recipients = new Map<string, string>();
  for (const { address } of [...to, ...cc, ...bcc]) {
    const key = addressKey(address);
    if (!recipients.has(key)) recipients.set(key, address);
  }
  return {
    stored,
    wire: stripBcc(stored),
    from: from.address,
    recipients: [...recipients.values()],
  };
}
