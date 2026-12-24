/** A database with one owner, into which mails are indexed as far as threading goes. */
import { normalizeSubject } from '@jodmai/core/subject';
import { createDb } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import { ensurePeople } from '../../src/ingest/records.ts';
import { newThread, placeMail } from '../../src/ingest/thread.ts';
import { testDatabase } from '../database.ts';

export type Fixture = {
  key: string;
  day: number;
  from: string;
  to: string[];
  id?: string;
  cites?: string[];
  subject?: string;
  own?: boolean;
  failed?: boolean;
  /** The key of the mail the owner's reply was written to answer. */
  answers?: string;
};

export async function threadStore(owner: string) {
  const database = await testDatabase();
  const db = createDb(database.url);
  await migrate(db);
  const { id: ownerId } = await db
    .insertInto('users')
    .values({ name: 'Owner', role: 'owner' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('addresses')
    .values({ address: owner, owner_id: ownerId, kind: 'primary' })
    .execute();
  await db.insertInto('blobs').values({ sha256: 'blob', size: 1, unused_since: null }).execute();

  const add = (mail: Fixture) =>
    db.transaction().execute(async (trx) => {
      const receivedAt = new Date(Date.UTC(2026, 11, 1) + mail.day * 86_400_000);
      const subject = mail.subject ?? 'Lunch';
      const topic = normalizeSubject(subject);
      const answered = mail.answers
        ? await trx
            .selectFrom('messages')
            .select('id')
            .where('fingerprint', '=', mail.answers)
            .executeTakeFirstOrThrow()
        : null;
      const { id } = await trx
        .insertInto('messages')
        .values({
          owner_id: ownerId,
          thread_id: await newThread(trx, ownerId, { topic, receivedAt }),
          answers_id: answered?.id ?? null,
          blob: 'blob',
          direction: mail.own ? 'out' : 'in',
          fingerprint: mail.key,
          message_id: mail.id ?? `${mail.key}@id`,
          in_reply_to: mail.cites ?? [],
          from_addr: mail.from,
          from_key: mail.from,
          mine: mail.from === owner,
          subject,
          topic,
          received_at: receivedAt,
          body_text: '',
          preview: '',
          has_html: false,
          has_layout: false,
          list_unsubscribe: false,
          spf: 'unknown',
          dkim: 'unknown',
          dmarc: 'unknown',
          verified: !mail.failed,
          derived: 'done',
          index_version: 1,
          created_seq: 1,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const addresses = [
        { role: 'from' as const, position: 0, address: mail.from },
        ...mail.to.map((address, position) => ({ role: 'to' as const, position, address })),
      ];
      await trx
        .insertInto('message_participants')
        .values(
          addresses.map((a) => ({
            ...a,
            message_id: id,
            owner_id: ownerId,
            address_key: a.address,
            name: null,
          })),
        )
        .execute();
      await placeMail(trx, ownerId, id);
    });

  /** As the indexer does for whom the owner wrote to. */
  const know = (addresses: string[]) =>
    ensurePeople(
      db,
      ownerId,
      addresses.filter((address) => address !== owner).map((address) => ({ address })),
      true,
    );

  return {
    add,
    db,
    know,
    ownerId,
    /**
     * The conversations these mails make, indexed in the order given. The owner knows
     * whom the mails of his own go to, and `known` besides.
     */
    async run(mails: Fixture[], known: string[] = []) {
      await db.deleteFrom('messages').execute();
      await db.deleteFrom('threads').execute();
      await db.deleteFrom('people').execute();
      await know([...known, ...mails.flatMap((mail) => (mail.own ? mail.to : []))]);
      for (const mail of mails) await add(mail);
      const rows = await db
        .selectFrom('messages')
        .select(['fingerprint', 'thread_id', 'newcomer'])
        .orderBy('fingerprint')
        .execute();
      const threads = new Map<string, string[]>();
      for (const { fingerprint, thread_id } of rows) {
        threads.set(thread_id, [...(threads.get(thread_id) ?? []), fingerprint]);
      }
      return {
        threads: [...threads.values()].map((keys) => keys.join(' ')).sort(),
        new: rows.filter((row) => row.newcomer).map((row) => row.fingerprint),
      };
    },
    async close() {
      await db.destroy();
      await database.drop();
    },
  };
}

/** Numbers from a seed (mulberry32). */
export function dice(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return {
    below,
    pick: <T>(list: T[]) => list[below(list.length)] as T,
    some: <T>(list: T[]) => list.filter(() => next() < 0.45),
  };
}
