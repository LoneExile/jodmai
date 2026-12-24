/**
 * `jodmai reindex`: makes anew all that is derived from the stored mail, of one message or of
 * all. What the owner did stays. Interrupted, the server does the rest.
 */

import { isId } from '../http/params.ts';
import { fault, rebuild } from '../ingest/derived.ts';
import type { IndexDeps } from '../ingest/index-message.ts';

export async function reindexMail(
  deps: IndexDeps,
  ownerId: string,
  messageId: string | null,
): Promise<number> {
  if (messageId !== null && !isId(messageId)) {
    deps.log.error('there is no such message');
    return 1;
  }
  let marked = deps.db
    .updateTable('messages')
    .set({ derived: 'waiting' })
    .where('owner_id', '=', ownerId);
  if (messageId !== null) marked = marked.where('id', '=', messageId);
  const messages = await marked.returning(['id', 'received_at']).execute();
  if (messageId !== null && messages.length === 0) {
    deps.log.error('there is no such message');
    return 1;
  }
  // As they arrived: a reply then finds what it answers already made.
  messages.sort((a, b) => a.received_at.getTime() - b.received_at.getTime());
  let done = 0;
  let failed = 0;
  for (const { id } of messages) {
    try {
      if ((await rebuild(deps, id)) === 'done') done++;
      else failed++;
    } catch (error) {
      failed++;
      deps.log.error(`message ${id} could not be made anew: ${fault(error)}`);
    }
  }
  deps.log.info(`reindexed ${messages.length}: ${done} done, ${failed} need attention`);
  return failed > 0 ? 1 : 0;
}
