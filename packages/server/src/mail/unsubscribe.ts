/**
 * Leaving a mailing list, on the owner's click and only then: a request to the list's address
 * where it asks for one and the mail passed its check, else a mail for him to send, else a
 * page for him to open.
 */
import { parseAddress } from '@jodmai/core/address';
import type { Unsubscribed } from '@jodmai/core/api';
import { listLeaving } from '@jodmai/core/mime';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';
import { type Request, sendPinned } from '../net/pinned-request.ts';
import { NotPublicError, type Resolve, resolvePublic } from '../net/public-address.ts';
import { createDraft, DraftError } from '../outbox/drafts.ts';
import { judgeMessage } from './queries.ts';

/** The status the list's server answered. */
export type OneClick = (url: URL) => Promise<number>;

/** Posts as RFC 8058 says, to a public address only. */
export function oneClickPost(
  { resolve = resolvePublic, request, protocols = ['https:'] } = {} as {
    resolve?: Resolve;
    request?: Request;
    protocols?: string[];
  },
): OneClick {
  return async (url) => {
    const pinned = await resolve(url, protocols);
    const body = 'List-Unsubscribe=One-Click';
    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': body.length,
    };
    return sendPinned(url, pinned, { method: 'POST', headers, body }, request);
  };
}

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** The mail a `mailto:` asks for. Its sender chose every word of it. */
function letter(mailto: string) {
  const [to = '', query = ''] = mailto.slice('mailto:'.length).split('?', 2);
  const address = parseAddress(decoded(to))?.address;
  const asked = new Map(
    query.split('&').map((pair) => {
      const [name = '', ...value] = pair.split('=');
      return [name.toLowerCase(), decoded(value.join('='))];
    }),
  );
  const subject = asked
    .get('subject')
    ?.replace(/\p{Cc}+/gu, ' ')
    .slice(0, 200);
  return address
    ? {
        to: [{ address }],
        subject: subject || 'unsubscribe',
        text: asked.get('body')?.slice(0, 2000) || 'unsubscribe',
      }
    : null;
}

export type Leaving = { db: Db; blobs: BlobStore; log: Log; post: OneClick };

/** `refused`: there is no way that may be taken. `failed`: the list did not take it. */
export async function unsubscribe(
  { db, blobs, log, post }: Leaving,
  ownerId: string,
  messageId: string,
): Promise<Unsubscribed | 'gone' | 'refused' | 'failed'> {
  const message = await db
    .selectFrom('messages')
    .select(['blob', 'verified'])
    .where('owner_id', '=', ownerId)
    .where('id', '=', messageId)
    .executeTakeFirst();
  if (!message) return 'gone';
  // Nothing a trick names is written to.
  if ((await judgeMessage(db, ownerId, messageId))?.marks.suspicious !== false) return 'refused';
  const ways = await listLeaving(await blobs.get(message.blob)).catch(() => null);
  if (!ways) return 'refused';
  if (ways.https && ways.oneClick && message.verified) {
    try {
      const status = await post(new URL(ways.https));
      return status >= 200 && status < 300 ? { done: 'sent' } : 'failed';
    } catch (error) {
      if (error instanceof NotPublicError) return 'refused';
      log.error(`a list could not be reached to leave it: ${(error as Error).name}`);
      return 'failed';
    }
  }
  const mail = ways.mailto ? letter(ways.mailto) : null;
  if (mail) {
    try {
      return { done: 'draft', draftId: await createDraft(db, ownerId, mail) };
    } catch (error) {
      if (error instanceof DraftError) return 'refused';
      throw error;
    }
  }
  return ways.https && URL.canParse(ways.https) ? { done: 'page', url: ways.https } : 'refused';
}
