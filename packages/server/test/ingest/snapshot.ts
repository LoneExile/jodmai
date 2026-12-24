/** Everything a reader could tell about an owner's mail, for comparing two mailboxes. */
import { sql } from 'kysely';
import type { BlobStore } from '../../src/blobs/index.ts';
import { createDb } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import type { IndexDeps } from '../../src/ingest/index-message.ts';
import { addAddress } from '../../src/mail/addresses.ts';

/** A migrated database with one owner; returns their id. */
export async function ownedMailbox(url: string): Promise<string> {
  const db = createDb(url);
  await migrate(db);
  const { id } = await db
    .insertInto('users')
    .values({ name: 'Owner', role: 'owner' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await addAddress(db, id, 'me@example.org', false);
  await db.destroy();
  return id;
}

export async function snapshot({ db, blobs }: IndexDeps & { blobs: BlobStore }) {
  const { rows } = await sql<{
    thread_id: string;
    blob: string;
    subject: string;
    direction: string;
    labels: string | null;
  }>`
    select m.thread_id, m.blob, m.subject, m.direction, m.seen, m.starred,
        m.derived, m.unreadable, m.index_version, m.from_addr, m.from_name, m.sent_at,
        m.message_id, m.refs, m.topic, m.verified, m.html, m.too_complex,
        m.body_text, m.newcomer, m.received_at,
        (select string_agg(coalesce(l.system, l.name), ',' order by coalesce(l.system, l.name))
          from message_labels ml join labels l on l.id = ml.label_id
          where ml.message_id = m.id) as labels,
        (select string_agg(p.role || ':' || p.address, ',' order by p.role, p.position)
          from message_participants p where p.message_id = m.id) as people,
        (select string_agg(a.filename || ':' || a.size, ',' order by a.part_id)
          from attachments a where a.message_id = m.id) as files
      from messages m order by m.subject, m.blob
  `.execute(db);
  // Every message's bytes are there and are the ones it names.
  for (const row of rows) await blobs.get(row.blob);
  const threads = new Map<string, string[]>();
  for (const { thread_id, subject } of rows) {
    threads.set(thread_id, [...(threads.get(thread_id) ?? []), subject]);
  }
  const known = await sql<{ address_key: string }>`
    select a.address_key from person_addresses a join people p on p.id = a.person_id
      where p.known order by 1
  `.execute(db);
  return {
    messages: rows.map(({ thread_id, ...row }) => ({
      ...row,
      thread: (threads.get(thread_id) as string[]).join(' + '),
    })),
    known: known.rows.map((row) => row.address_key),
  };
}

/** How many deliveries are not in the mailbox at all. */
export async function unlisted({ db }: IndexDeps): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from deliveries where message_ref is null
  `.execute(db);
  return rows[0]?.n ?? 0;
}
