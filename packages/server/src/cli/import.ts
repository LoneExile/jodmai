import { acceptImport } from '../ingest/accept.ts';
import { fault, type IndexDeps, indexDelivery, ownerAddresses } from '../ingest/index-message.ts';
import { mailUnder } from '../ingest/sources.ts';

/** `jodmai import`: safe to run again, since what is there is not taken twice. */
export async function importMail(
  deps: IndexDeps,
  ownerId: string,
  path: string,
  options: { label?: string; sent?: boolean },
): Promise<number> {
  const mine = await ownerAddresses(deps.db, ownerId);
  const count = { added: 0, already: 0, failed: 0, attention: 0, skipped: 0, foreign: 0 };
  const strangers = new Set<string>();

  for await (const source of mailUnder(path, options, () => count.skipped++)) {
    // Sent mail from an address not on the list would look received, so it waits for that.
    if (source.sent) {
      const headers = await deps.reader.headers(source.raw).catch(() => null);
      const from = headers?.from?.address;
      if (from && !mine(from)) {
        strangers.add(from);
        count.foreign++;
        continue;
      }
    }
    const accepted = await acceptImport(
      deps,
      ownerId,
      source.raw,
      { folder: source.folder, fromSent: source.sent },
      source.receivedAt,
    );
    if (accepted.duplicate) count.already++;
    else count.added++;
    try {
      const { attention } = await indexDelivery(deps, accepted.deliveryId);
      if (attention) count.attention++;
    } catch (error) {
      // It stays pending, and the server tries it again.
      count.failed++;
      deps.log.error(`a message could not be indexed yet: ${fault(error)}`);
    }
  }

  deps.log.info(
    `imported ${count.added} messages, ${count.already} already there` +
      (count.attention > 0 ? `; ${count.attention} need attention` : '') +
      (count.skipped > 0 ? `; ${count.skipped} files that are not mail` : ''),
  );
  if (count.foreign > 0) {
    deps.log.error(
      `left out ${count.foreign} messages in Sent folders, from addresses that are not yours: ` +
        `${[...strangers].slice(0, 20).join(', ')}\n` +
        'add each with "jodmai address add <address> --external", then run the import again',
    );
  }
  return count.foreign > 0 || count.failed > 0 ? 1 : 0;
}
