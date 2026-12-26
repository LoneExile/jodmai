/** What is kept sealed with APP_KEY, so that a copy of the database alone opens none of it. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** `context` says what it is, so that one sealed thing cannot stand in for another. */
export function seal(appKey: Uint8Array, context: string, text: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', appKey, iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]);
}

/** Null when another APP_KEY sealed it, or it is damaged. */
export function unseal(appKey: Uint8Array, context: string, sealed: Buffer): string | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', appKey, sealed.subarray(0, 12))
      .setAAD(Buffer.from(context))
      .setAuthTag(sealed.subarray(-16));
    return decipher.update(sealed.subarray(12, -16), undefined, 'utf8') + decipher.final('utf8');
  } catch {
    return null;
  }
}
