/** Where the sends of some mails stand, for the screen. */
import type { SendState } from '@jodmai/core/api';
import type { Db } from '../db/client.ts';

/** By message id; the latest send of each, and none for one that was undone. */
export async function sendStates(db: Db, messageIds: string[]): Promise<Map<string, SendState>> {
  if (messageIds.length === 0) return new Map();
  const sends = await db
    .selectFrom('outbox')
    .select(['id', 'draft_id', 'message_id', 'state', 'send_after', 'reason', 'code'])
    .where('message_id', 'in', messageIds)
    .where('replaced_by', 'is', null)
    .where('state', '!=', 'cancelled')
    .execute();
  if (sends.length === 0) return new Map();
  const recipients = await db
    .selectFrom('outbox_recipients')
    .select(['outbox_id', 'address', 'state'])
    .where(
      'outbox_id',
      'in',
      sends.map((send) => send.id),
    )
    .orderBy('address')
    .execute();
  return new Map(
    sends.map((send) => [
      send.message_id as string,
      {
        outboxId: send.id,
        draftId: send.draft_id,
        state: send.state as SendState['state'],
        sendAfter: send.send_after.toISOString(),
        reason: send.reason,
        code: send.code,
        recipients: recipients
          .filter((one) => one.outbox_id === send.id)
          .map(({ address, state }) => ({ address, state })),
      },
    ]),
  );
}
