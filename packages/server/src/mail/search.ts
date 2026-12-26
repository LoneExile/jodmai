/**
 * Finds the owner's mail. Every word is looked for inside other words, by the trigram index on
 * `messages.search`. Spam and Bin are looked at only when asked for, and what lies there says so.
 */
import type { Aside, Found, FoundFile, FoundPerson, SearchPage } from '@jodmai/core/api';
import {
  asks,
  CURLY,
  DIGITS,
  type SearchQuery,
  STRAIGHT,
  THAI_DIGITS,
  UNSEEN_CHARS,
} from '@jodmai/core/search';
import { type RawBuilder, sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { lanesOf } from './conversations.ts';
import {
  acquaintances,
  addressee,
  blockedSenders,
  type Cursor,
  columns,
  folders,
  judge,
  type Row,
  writeCursor,
} from './queries.ts';

const MOST_FILES = 6;
const MOST_PEOPLE = 6;
const SNIPPET = 160;
const BEFORE_THE_WORD = 30;

/** `text` somewhere in the value, case aside; `%`, `_` and `\` stand for themselves. */
const has = (value: RawBuilder<unknown>, text: string) =>
  sql<boolean>`${value} ilike ${`%${text.replace(/[\\%_]/g, '\\$&')}%`}`;

/** The same against `messages.search`, which holds its text already lowered. */
const holds = (text: string) =>
  sql<boolean>`m.search like lower(${`%${text.replace(/[\\%_]/g, '\\$&')}%`})`;

/** A column compared as `messages.search` holds its text. */
const SARA_AM = '\u0e4d([\u0e48-\u0e4b]?)\u0e32';
const folded = (value: RawBuilder<unknown>) =>
  sql<string>`regexp_replace(translate(normalize(${value}, NFC),
    ${CURLY + THAI_DIGITS + UNSEEN_CHARS}, ${STRAIGHT + DIGITS}), ${SARA_AM}, ${'\\1\u0e33'}, 'g')`;

const all = (conditions: RawBuilder<boolean>[]) =>
  conditions.length === 0
    ? sql<boolean>`true`
    : sql<boolean>`(${sql.join(conditions, sql` and `)})`;

/** What `m` must be, its words aside. */
function filters(q: SearchQuery, timeZone: string): RawBuilder<boolean>[] {
  const day = (value: string) => sql`(${value}::date::timestamp at time zone ${timeZone})`;
  return [
    ...q.from.map((text) => has(folded(sql`concat_ws(' ', m.from_name, m.from_addr)`), text)),
    ...q.to.map(
      (text) => sql<boolean>`exists (
        select 1 from message_participants p
          where p.message_id = m.id and p.role in ('to', 'cc', 'bcc')
            and ${has(folded(sql`concat_ws(' ', p.name, p.address)`), text)})`,
    ),
    ...q.subject.map((text) => has(folded(sql`m.subject`), text)),
    ...q.label.map(
      (name) => sql<boolean>`exists (
        select 1 from message_labels l join labels b on b.id = l.label_id
          where l.message_id = m.id and lower(b.name) = lower(${name}))`,
    ),
    ...(q.attachment
      ? [
          sql<boolean>`exists (
          select 1 from attachments a where a.message_id = m.id and not a.placed)`,
        ]
      : []),
    ...(q.unread ? [sql<boolean>`not m.seen`] : []),
    ...(q.before ? [sql<boolean>`m.received_at < ${day(q.before)}`] : []),
    ...(q.after ? [sql<boolean>`m.received_at >= ${day(q.after)}`] : []),
  ];
}

/** The text around the earliest of the words in the body; with none there, the mail's start. */
const snippet = (words: string[]) => {
  if (words.length === 0) return sql<string>`m.preview`;
  const places = words.map(
    (word) => sql`nullif(position(lower(${word}) in lower(m.body_text)), 0)`,
  );
  // `least` passes over the words that are not there.
  const at = sql`least(${sql.join(places)})`;
  return sql<string>`case when ${at} is null then m.preview else
      case when ${at} > ${BEFORE_THE_WORD + 1} then '…' else '' end ||
      substr(m.body_text, greatest(1, ${at} - ${BEFORE_THE_WORD}), ${SNIPPET})
    end`;
};

type Hit = Row & { chat_id: string | null; snippet: string; junk: boolean; bin: boolean };

const aside = ({ junk, bin }: { junk: boolean; bin: boolean }): Aside =>
  bin ? 'bin' : junk ? 'spam' : null;

export async function search(
  db: Db,
  ownerId: string,
  q: SearchQuery,
  { cursor, limit, timeZone }: { cursor: Cursor | null; limit: number; timeZone: string },
): Promise<SearchPage> {
  const nothing = { items: [], files: [], people: [], away: 0, next: null };
  if (!asks(q)) return nothing;
  const { shows, away, junked, binned } = await folders(db, ownerId);
  const blocked = await blockedSenders(db, ownerId);
  // Said of what would otherwise be said to lie in Spam.
  const why = (row: { junk: boolean; bin: boolean; from_key: string | null }) =>
    aside(row) === 'spam' && blocked.has(row.from_key ?? '') && { blocked: true as const };
  const places = { mail: sql<boolean>`not ${away}`, spam: shows.junk, bin: shows.trash };
  const place = q.in === 'anywhere' ? sql<boolean>`true` : places[q.in];
  const narrowed = all(filters(q, timeZone));
  const words = all(q.words.map(holds));
  const matches = sql<boolean>`m.owner_id = ${ownerId} and ${words} and ${narrowed}`;
  const after = cursor
    ? sql`where h.received_at < ${cursor.at}::timestamptz
        or (h.received_at = ${cursor.at}::timestamptz and h.thread_id > ${cursor.id}::uuid)`
    : sql``;
  // One line a conversation: its newest mail that answers.
  const { rows: hits } = await sql<{ id: string; thread_id: string; at: string }>`
    select h.id, h.thread_id, h.received_at::text as at from (
      select distinct on (m.thread_id) m.thread_id, m.id, m.received_at from messages m
        where ${matches} and ${place}
        order by m.thread_id, m.received_at desc, m.id
    ) h ${after}
    order by h.received_at desc, h.thread_id
    limit ${limit + 1}
  `.execute(db);
  const page = hits.slice(0, limit);
  const owner = await acquaintances(db, ownerId);

  const { rows } = await sql<Hit>`
    select ${columns}, m.chat_id, ${snippet(q.words)} as snippet,
        ${junked} as junk, ${binned} as bin
      from messages m where m.id = any(${page.map((hit) => hit.id)}::uuid[])
  `.execute(db);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const tabs = await lanesOf(
    db,
    ownerId,
    rows.flatMap((row) => row.chat_id ?? []),
  );
  const items = page.flatMap(({ id }): Found[] => {
    const row = byId.get(id);
    if (!row) return [];
    const { from, marks } = judge(row, owner);
    return [
      {
        id: row.thread_id,
        messageId: row.id,
        chatId: row.chat_id,
        lane: tabs.get(row.chat_id ?? '') ?? null,
        place: aside(row),
        subject: row.subject,
        people: [{ ...from, you: row.mine && row.verified }],
        preview: row.snippet.replace(/\s+/g, ' ').trim(),
        at: row.received_at.toISOString(),
        unread: !row.seen,
        starred: row.starred,
        count: 1,
        attachments: row.attachments,
        marks,
        ...why(row),
      },
    ];
  });
  const end = page.at(-1);
  const next = hits.length > limit && end ? writeCursor({ at: end.at, id: end.thread_id }) : null;
  if (cursor) return { ...nothing, items, next };

  const aways =
    q.in === 'mail'
      ? await sql<{ count: number }>`
          select count(*)::int as count from messages m where ${matches} and ${away}
        `.execute(db)
      : null;
  return {
    items,
    files: q.words.length > 0 ? await files() : [],
    people: q.words.length > 0 ? await people() : [],
    away: aways?.rows[0]?.count ?? 0,
    next,
  };

  async function files(): Promise<FoundFile[]> {
    const named = all(q.words.map((word) => has(folded(sql`a.filename`), word)));
    const { rows } = await sql<
      Hit & { file_id: string; filename: string; size: string; content_type: string }
    >`
      select ${columns}, m.chat_id, a.id as file_id, a.filename, a.size, a.content_type,
          ${junked} as junk, ${binned} as bin
        from attachments a join messages m on m.id = a.message_id
        where m.owner_id = ${ownerId} and not a.placed and ${named} and ${narrowed} and ${place}
        order by m.received_at desc, a.id
        limit ${MOST_FILES}
    `.execute(db);
    return rows.map((row) => ({
      id: row.file_id,
      filename: row.filename,
      contentType: row.content_type,
      size: Number(row.size),
      threadId: row.thread_id,
      chatId: row.chat_id,
      from: judge(row, owner).from,
      at: row.received_at.toISOString(),
      place: aside(row),
      ...why(row),
    }));
  }

  /** Those with a conversation that has something outside Spam and Bin. */
  async function people(): Promise<FoundPerson[]> {
    const named = all(
      q.words.map((word) => has(folded(sql`concat_ws(' ', p.name, a.address)`), word)),
    );
    const { rows } = await sql<{
      person_id: string;
      name: string | null;
      address: string;
      chat_id: string;
    }>`
      select * from (
        select distinct on (p.id) p.id as person_id, p.name, a.address, c.id as chat_id,
            c.last_at
          from people p
          join person_addresses a on a.person_id = p.id
          join chat_members k on k.person_id = p.id
          join chats c on c.id = k.chat_id
          where p.owner_id = ${ownerId} and ${named}
            and exists (select 1 from messages m where m.chat_id = c.id and not ${away})
          order by p.id, (c.kind = 'direct') desc, c.last_at desc, a.address
      ) found
      order by found.last_at desc, found.person_id
      limit ${MOST_PEOPLE}
    `.execute(db);
    const lanes = await lanesOf(
      db,
      ownerId,
      rows.map((row) => row.chat_id),
    );
    return rows.map((row) => ({
      personId: row.person_id,
      person: addressee({ name: row.name || null, address: row.address }, owner),
      chatId: row.chat_id,
      lane: lanes.get(row.chat_id) ?? 'people',
    }));
  }
}
