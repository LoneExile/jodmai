/** Tells copies of one message apart from different messages. */
import { addressKey } from './address.ts';
import type { ParsedMail } from './types.ts';

/**
 * SHA-256 over what the sender wrote: sender, date, subject, id, bodies and attachments.
 * What servers add on the way (trace and authentication headers) is not part of it.
 */
export async function fingerprint(mail: ParsedMail): Promise<string> {
  const written = JSON.stringify([
    mail.from ? addressKey(mail.from.address) : null,
    mail.date?.toISOString() ?? null,
    mail.subject,
    mail.messageId,
    mail.text,
    mail.html,
    mail.parts.map((part) => part.sha256),
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(written));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
