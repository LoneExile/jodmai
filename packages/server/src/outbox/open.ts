/** The provider that sends, and the notes in the mail bucket that go with it. */
import { cloudflareProvider } from '@jodmai/providers/cloudflare/index';
import { s3Client, s3ObjectStore } from '@jodmai/providers/object-store';
import type { Config } from '../config.ts';
import { sendMarkers } from './markers.ts';

export function openSending(
  mail: NonNullable<Config['mail']>,
  send: NonNullable<NonNullable<Config['mail']>['send']>,
) {
  const store = s3ObjectStore(s3Client(mail), mail.bucket);
  return { provider: cloudflareProvider({ ...send, store }), markers: sendMarkers(store) };
}
