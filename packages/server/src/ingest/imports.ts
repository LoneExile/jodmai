/**
 * What makes one import: the files it reads. Run again on the same files, it is the same
 * import, and takes up where it stopped.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { Db } from '../db/client.ts';
import type { MailFile } from './sources.ts';

export async function identityOf(files: MailFile[]): Promise<string> {
  const lines: string[] = [];
  for (const { path, folder, sent } of files) {
    const hash = createHash('sha256');
    try {
      for await (const chunk of createReadStream(path)) hash.update(chunk);
    } catch {
      // Reading it will say what is wrong; a file that cannot be read is not part of this.
      continue;
    }
    lines.push(JSON.stringify([hash.digest('hex'), folder, sent]));
  }
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex');
}

/** The record of this import, made if it is the first run of it. */
export const openImport = (db: Db, ownerId: string, identity: string) =>
  db
    .insertInto('imports')
    .values({ owner_id: ownerId, identity, finished_at: null })
    // Nothing changes; the row is returned whether it was there or not.
    .onConflict((conflict) => conflict.columns(['owner_id', 'identity']).doUpdateSet({ identity }))
    .returning(['id', 'started_at'])
    .executeTakeFirstOrThrow();

/** An import with nothing left to do adds nothing more, ever. */
export const finishImport = (db: Db, importId: string) =>
  db
    .updateTable('imports')
    .set({ finished_at: new Date() })
    .where('id', '=', importId)
    .where('finished_at', 'is', null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('deliveries')
            .select('id')
            .where('import_id', '=', importId)
            .where('state', '!=', 'indexed'),
        ),
      ),
    )
    .execute();
