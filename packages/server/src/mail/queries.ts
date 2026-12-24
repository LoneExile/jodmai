/** What the pages read. Every query is of one owner's mail and nobody else's. */
import type {
  Folder,
  Listed,
  Marks,
  MessageView,
  Person,
  Summary,
  ThreadView,
} from '@jodmai/core/api';
import { impersonationSigns } from '@jodmai/core/sender';
import type { Verdict } from '@jodmai/core/types';
import { type RawBuilder, sql } from 'kysely';
import type { Db } from '../db/client.ts';
import type { Derived, ParticipantRole } from '../db/schema.ts';

/** An id no row has, for a label the owner does not have yet. */
const NONE = '00000000-0000-0000-0000-000000000000';

/** Which of the owner's messages `m` each folder shows. */
async function folders(db: Db, ownerId: string) {
  const rows = await db
    .selectFrom('labels')
    .select(['id', 'system'])
    .where('owner_id', '=', ownerId)
    .where('system', 'is not', null)
    .execute();
  const id = (system: string) => rows.find((row) => row.system === system)?.id ?? NONE;
  const has = (label: string) => sql<boolean>`exists (
    select 1 from message_labels l where l.message_id = m.id and l.label_id = ${id(label)})`;
  /** In the bin or junk: shown only there. */
  const away = sql<boolean>`(${has('junk')} or ${has('trash')})`;
  const inbox = sql<boolean>`(${has('inbox')} and not ${away})`;
  // What the owner said of the sender decides before what the message says of itself.
  const update = sql<boolean>`coalesce((
    select p.category_override = 'update' from person_addresses a
      join people p on p.id = a.person_id
      where a.owner_id = m.owner_id and a.address_key = m.from_key), m.automated)`;
  const shows: Record<Folder, RawBuilder<boolean>> = {
    inbox,
    starred: sql<boolean>`(m.starred and not ${away})`,
    sent: sql<boolean>`(m.direction = 'out' and not ${has('trash')})`,
    archive: sql<boolean>`(m.direction = 'in' and not ${has('inbox')} and not ${away})`,
    // A conversation the owner writes in is not a newsletter.
    updates: sql<boolean>`(${inbox} and ${update} and not exists (
      select 1 from messages o where o.thread_id = m.thread_id and o.direction = 'out'))`,
    junk: sql<boolean>`(${has('junk')} and not ${has('trash')})`,
    trash: has('trash'),
  };
  return { shows, away };
}

type Row = {
  id: string;
  thread_id: string;
  from_addr: string | null;
  from_name: string | null;
  from_key: string | null;
  mine: boolean;
  verified: boolean;
  newcomer: boolean;
  derived: Derived;
  subject: string;
  preview: string;
  received_at: Date;
  seen: boolean;
  starred: boolean;
  attachments: number;
  in_folder: boolean;
  away: boolean;
};

const columns = sql`m.id, m.thread_id, m.from_addr, m.from_name, m.from_key, m.mine,
  m.verified, m.newcomer, m.derived, m.subject, m.preview, m.received_at, m.seen, m.starred,
  (select count(*)::int from attachments a where a.message_id = m.id and not a.inline)
    as attachments`;

function marks(row: Row): Marks {
  const you = row.mine && row.verified;
  const from = row.from_addr
    ? { address: row.from_addr, ...(row.from_name && { name: row.from_name }) }
    : null;
  const signs = you ? [] : impersonationSigns({ from });
  const unusualAddress = signs.includes('lookalike_domain');
  return {
    you,
    unverified: !row.verified,
    // An unusual address is only unusual, until the check fails as well.
    suspicious: signs.includes('name_address_mismatch') || (unusualAddress && !row.verified),
    unusualAddress,
    newInThread: row.newcomer,
    attention: row.derived === 'attention',
  };
}

const sender = (row: Row): Person => ({ name: row.from_name, address: row.from_addr });

export type Cursor = { at: string; id: string };

export async function listThreads(
  db: Db,
  ownerId: string,
  folder: Folder,
  { cursor, limit }: { cursor: Cursor | null; limit: number },
): Promise<{ items: Listed[]; next: Cursor | null; seq: number }> {
  const { shows, away } = await folders(db, ownerId);
  const after = cursor
    ? sql`and (t.last_at < ${cursor.at}::timestamptz
        or (t.last_at = ${cursor.at}::timestamptz and t.id > ${cursor.id}))`
    : sql``;
  // The time as text, so that a page starts exactly where the one before it ended.
  const { rows: threads } = await sql<Cursor>`
    select t.id, t.last_at::text as at from threads t
      where t.owner_id = ${ownerId} ${after}
        and exists (select 1 from messages m where m.thread_id = t.id and ${shows[folder]})
      order by t.last_at desc, t.id
      limit ${limit + 1}
  `.execute(db);
  const page = threads.slice(0, limit);

  const { rows } = await sql<Row>`
    select ${columns}, ${shows[folder]} as in_folder, ${away} as away from messages m
      where m.owner_id = ${ownerId} and m.thread_id = any(${page.map((t) => t.id)}::uuid[])
      order by m.received_at, m.id
  `.execute(db);
  const byThread = Map.groupBy(rows, (row) => row.thread_id);
  const apart = folder === 'junk' || folder === 'trash';

  const items = page.flatMap(({ id }): Listed[] => {
    const all = byThread.get(id) ?? [];
    const here = all.filter((row) => row.in_folder);
    const latest = here.at(-1);
    if (!latest) return [];
    const shown = apart ? here : all.filter((row) => !row.away);
    const people = new Map<string, Listed['people'][number]>();
    for (let i = shown.length - 1; i >= 0 && people.size < 3; i--) {
      const row = shown[i] as Row;
      const you = row.mine && row.verified;
      const key = you ? '' : (row.from_key ?? row.id);
      if (!people.has(key)) people.set(key, { ...sender(row), you });
    }
    return [
      {
        id,
        subject: latest.subject,
        people: [...people.values()],
        preview: latest.preview,
        at: latest.received_at.toISOString(),
        unread: here.some((row) => !row.seen),
        starred: shown.some((row) => row.starred),
        count: shown.length,
        attachments: shown.reduce((sum, row) => sum + row.attachments, 0),
        marks: marks(latest),
      },
    ];
  });
  const change = await db
    .selectFrom('changes')
    .select('seq')
    .where('owner_id', '=', ownerId)
    .orderBy('seq', 'desc')
    .limit(1)
    .executeTakeFirst();
  const next = threads.length > limit ? (page.at(-1) as Cursor) : null;
  return { items, next, seq: change?.seq ?? 0 };
}

/** How many conversations hold something unread, where the rail says so. */
export async function unreadCounts(db: Db, ownerId: string) {
  const { shows } = await folders(db, ownerId);
  const count = async (folder: Folder) => {
    const { rows } = await sql<{ count: number }>`
      select count(distinct m.thread_id)::int as count from messages m
        where m.owner_id = ${ownerId} and not m.seen and ${shows[folder]}
    `.execute(db);
    return rows[0]?.count ?? 0;
  };
  return { inbox: await count('inbox'), updates: await count('updates') };
}

async function participants(db: Db, ownerId: string, messageIds: string[]) {
  const rows =
    messageIds.length === 0
      ? []
      : await db
          .selectFrom('message_participants')
          .select(['message_id', 'role', 'name', 'address'])
          .where('owner_id', '=', ownerId)
          .where('message_id', 'in', messageIds)
          .orderBy('position')
          .execute();
  return (messageId: string, role: ParticipantRole): Person[] =>
    rows
      .filter((row) => row.message_id === messageId && row.role === role)
      .map(({ name, address }) => ({ name, address }));
}

const summary = (row: Row, of: Awaited<ReturnType<typeof participants>>): Summary => ({
  id: row.id,
  from: sender(row),
  to: of(row.id, 'to'),
  cc: of(row.id, 'cc'),
  at: row.received_at.toISOString(),
  preview: row.preview,
  seen: row.seen,
  starred: row.starred,
  attachments: row.attachments,
  marks: marks(row),
});

/** A conversation; what is in junk or the bin shows only when read from there. */
export async function threadView(
  db: Db,
  ownerId: string,
  threadId: string,
  folder: Folder,
): Promise<ThreadView | null> {
  const { shows, away } = await folders(db, ownerId);
  const { rows } = await sql<Row>`
    select ${columns}, ${shows[folder]} as in_folder, ${away} as away from messages m
      where m.owner_id = ${ownerId} and m.thread_id = ${threadId}
      order by m.received_at, m.id
  `.execute(db);
  const apart = folder === 'junk' || folder === 'trash';
  const kept = rows.filter((row) => (apart ? row.in_folder : !row.away));
  const shown = kept.length > 0 ? kept : rows;
  const latest = shown.at(-1);
  if (!latest) return null;
  const of = await participants(
    db,
    ownerId,
    shown.map((row) => row.id),
  );
  return { id: threadId, subject: latest.subject, messages: shown.map((row) => summary(row, of)) };
}

/** A message as stored; its HTML is read from the original by the caller. */
export async function storedMessage(db: Db, ownerId: string, id: string) {
  const { rows } = await sql<
    Row & {
      blob: string;
      sent_at: Date | null;
      date_text: string | null;
      body_text: string;
      quote_start: number | null;
      signature_start: number | null;
      has_html: boolean;
      unreadable: boolean;
      spf: Verdict;
      dkim: Verdict;
      dmarc: Verdict;
    }
  >`
    select ${columns}, m.blob, m.sent_at, m.date_text, m.body_text, m.quote_start, m.signature_start,
        m.has_html, m.unreadable, m.spf, m.dkim, m.dmarc
      from messages m where m.owner_id = ${ownerId} and m.id = ${id}
  `.execute(db);
  const row = rows[0];
  if (!row) return null;
  const of = await participants(db, ownerId, [id]);
  const attachments = await db
    .selectFrom('attachments')
    .select(['id', 'filename', 'content_type', 'size', 'content_id', 'inline'])
    .where('owner_id', '=', ownerId)
    .where('message_id', '=', id)
    .orderBy(sql`string_to_array(part_id, '.')::int[]`)
    .execute();
  const { attachments: _, ...rest } = summary(row, of);
  const view: Omit<MessageView, 'html' | 'tooComplex'> = {
    ...rest,
    threadId: row.thread_id,
    subject: row.subject,
    bcc: of(id, 'bcc'),
    replyTo: of(id, 'reply-to'),
    sentAt: row.sent_at?.toISOString() ?? null,
    sentText: row.date_text,
    text: row.body_text,
    quoteStart: row.quote_start,
    signatureStart: row.signature_start,
    attachments: attachments.map((a) => ({
      id: a.id,
      filename: a.filename,
      contentType: a.content_type,
      size: a.size,
      contentId: a.content_id,
      inline: a.inline,
    })),
    auth: { spf: row.spf, dkim: row.dkim, dmarc: row.dmarc, verified: row.verified },
  };
  return { view, blob: row.blob, hasHtml: row.has_html && !row.unreadable };
}
