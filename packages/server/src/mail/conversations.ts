/**
 * What Talk reads: the conversations of a tab, one conversation and its files. Which tab a
 * conversation is in and what is unread in it are worked out as they are read.
 */
import { addressKey } from '@jodmai/core/address';
import type {
  Attachment,
  ChatFile,
  ChatList,
  ChatListed,
  ChatMember,
  ChatMessage,
  ChatView,
  DeskPlace,
  Folder,
  NotifyChoice,
  Person,
  TalkPlace,
} from '@jodmai/core/api';
import type { ChatKind, Lane } from '@jodmai/core/chat';
import { visibleText } from '@jodmai/core/quote';
import { isNoReply } from '@jodmai/core/sender';
import { type RawBuilder, sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { sendStates } from '../outbox/state.ts';
import { latestSeq } from './changes.ts';
import {
  type Acquaintances,
  acquaintances,
  addressee,
  type Cursor,
  columns,
  folders,
  judge,
  type Row,
  recipients,
  shownOf,
  summary,
  writeCursor,
} from './queries.ts';

/** Messages of a conversation given at once; the rest come when asked for. */
const PAGE = 30;
/** Beyond either, a mail is read on a page of its own. */
const LETTER_CHARS = 600;
const LETTER_LINES = 8;
const LISTED = 10;

/** What `laneFor` says, said to the database so that a tab can be paged. */
const LANE = sql<Lane>`(case
  when c.kind in ('unverified', 'newcomer') then 'new'
  when c.override = 'person' then 'people'
  when c.override = 'update' then 'updates'
  when c.kind in ('list', 'update') then 'updates'
  when c.kind in ('self', 'blind') then 'people'
  when c.any_known then 'people'
  else 'new' end)`;

/**
 * The owner's conversations with where he moved each and whether he knows anybody in it. A
 * list is moved as itself; a sender as a person, wherever they write from.
 */
const chosen = (ownerId: string) => sql`
  select c.id, c.key, c.kind, c.last_at, p.notify, p.archived_up_to,
    coalesce(p.category, case when c.kind in ('direct', 'update') then (
      select pe.category_override from chat_members k join people pe on pe.id = k.person_id
        where k.chat_id = c.id limit 1) end) as override,
    exists (select 1 from chat_members k join people pe on pe.id = k.person_id
      where k.chat_id = c.id and (pe.known or pe.accepted)) as any_known
  from chats c left join chat_prefs p on p.owner_id = c.owner_id and p.key = c.key
  where c.owner_id = ${ownerId}`;

type Chosen = {
  id: string;
  kind: ChatKind;
  at: string;
  lane: Lane;
  notify: NotifyChoice | null;
};

type Member = { id: string; person: ChatMember };

type LatestRow = Row & { chat_id: string; direction: 'in' | 'out' };

/** Who each conversation is with, named as the screen may name them. */
async function membersOf(
  db: Db,
  chatIds: string[],
  owner: Acquaintances,
): Promise<Map<string, Member[]>> {
  // Of several addresses of one person, the one last heard from here stands for them.
  const { rows } = await sql<{
    chat_id: string;
    id: string;
    name: string;
    address: string;
    notify: NotifyChoice | null;
    blocked: boolean;
  }>`
    select distinct on (k.chat_id, k.person_id)
        k.chat_id, pe.id, pe.name, pe.notify, pe.blocked, a.address
      from chat_members k
      join people pe on pe.id = k.person_id
      join person_addresses a on a.person_id = pe.id
      left join lateral (
        select max(m.received_at) as at from messages m
          where m.chat_id = k.chat_id and m.from_key = a.address_key
      ) heard on true
      where k.chat_id = any(${chatIds}::uuid[])
      order by k.chat_id, k.person_id, heard.at desc nulls last, a.address_key
  `.execute(db);
  const members = new Map<string, Member[]>();
  for (const row of rows) {
    const person = addressee(
      {
        name: row.name || null,
        address: row.address,
        ...(owner.knows(addressKey(row.address)) && { known: true as const }),
      },
      owner,
    );
    const list = members.get(row.chat_id) ?? [];
    const { id: personId, notify, blocked } = row;
    list.push({ id: personId, person: { ...person, personId, notify, blocked } });
    members.set(row.chat_id, list);
  }
  for (const list of members.values()) {
    list.sort((a, b) =>
      (a.person.name ?? a.person.address ?? '').localeCompare(
        b.person.name ?? b.person.address ?? '',
      ),
    );
  }
  return members;
}

/** Of a list its id; of an unverified one the address it claims, and no name. */
type Latest = { list_id: string | null; from_addr: string | null };

const facts = (kind: ChatKind, latest: Latest | undefined, members: Member[]) => ({
  members:
    kind === 'unverified'
      ? [
          {
            name: null,
            address: latest?.from_addr ?? null,
            personId: null,
            notify: null,
            blocked: false,
          },
        ]
      : members.map((member) => member.person),
  ...(kind === 'list' && latest?.list_id && { list: latest.list_id }),
});

export async function listChats(
  db: Db,
  ownerId: string,
  lane: Lane,
  { cursor, limit }: { cursor: Cursor | null; limit: number },
): Promise<ChatList> {
  // Before the rows: what comes in between is newer than the number, and no action of this
  // list touches it.
  const seq = await latestSeq(db, ownerId);
  const { shows, away } = await folders(db, ownerId);
  const after = cursor
    ? sql`and (c.last_at, c.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`
    : sql``;
  // Listed while something in it is in the inbox, or he has written in it since he last
  // archived it.
  const { rows } = await sql<Chosen>`
    with c as (${chosen(ownerId)})
    select c.id, c.kind, c.last_at::text as at, c.notify, ${LANE} as lane
      from c
      where ${LANE} = ${lane} ${after}
        and exists (select 1 from messages m where m.chat_id = c.id and (${shows.inbox}
          or (m.direction = 'out' and not ${away}
            and m.created_seq > coalesce(c.archived_up_to, -1))))
      order by c.last_at desc, c.id desc
      limit ${limit + 1}
  `.execute(db);
  const page = rows.slice(0, limit);
  const ids = page.map((row) => row.id);
  const tabs = await unreadTabs(db, ownerId, shows.inbox);
  if (ids.length === 0) return { items: [], next: null, seq, unread: tabs };
  const owner = await acquaintances(db, ownerId);
  const members = await membersOf(db, ids, owner);
  // The latest mail of each, and the latest of those that came from somebody else.
  const latest = await sql<LatestRow & Body>`
    select ${columns}, m.chat_id, m.direction, m.body_text, m.quote_start, m.signature_start,
        m.has_layout
      from messages m
      where m.id in (
        select distinct on (m.chat_id, m.direction = 'in') m.id from messages m
          where m.chat_id = any(${ids}::uuid[]) and not ${away}
          order by m.chat_id, m.direction = 'in', m.received_at desc, m.id desc)
      order by m.received_at, m.id
  `.execute(db);
  const unread = await sql<{ chat_id: string; count: number }>`
    select m.chat_id, count(*)::int as count from messages m
      where m.chat_id = any(${ids}::uuid[]) and m.direction = 'in' and not m.seen
        and ${shows.inbox}
      group by m.chat_id
  `.execute(db);
  const last = Map.groupBy(latest.rows, (row) => row.chat_id);
  const counts = new Map(unread.rows.map((row) => [row.chat_id, row.count]));
  const items = page.map((row): ChatListed => {
    const newest = last.get(row.id)?.at(-1);
    const heard = last.get(row.id)?.findLast((one) => one.direction === 'in');
    return {
      id: row.id,
      kind: row.kind,
      lane: row.lane,
      ...facts(row.kind, newest, members.get(row.id) ?? []),
      letter: !!newest && isLetter(newest, said(newest)),
      subject: newest?.subject ?? '',
      preview: newest?.preview ?? '',
      outgoing: newest?.direction === 'out',
      marks: heard ? judge(heard, owner).marks : null,
      lastAt: new Date(row.at).toISOString(),
      unread: counts.get(row.id) ?? 0,
      notify: row.notify,
    };
  });
  const end = page.at(-1);
  return {
    items,
    next: rows.length > limit && end ? writeCursor({ at: end.at, id: end.id }) : null,
    seq,
    unread: tabs,
  };
}

/** In how many conversations of each tab something in the inbox is unread. */
async function unreadTabs(
  db: Db,
  ownerId: string,
  inbox: RawBuilder<boolean>,
): Promise<Record<Lane, number>> {
  const { rows } = await sql<{ lane: Lane; count: number }>`
    with c as (${chosen(ownerId)})
    select ${LANE} as lane, count(*)::int as count from c
      where c.id in (select m.chat_id from messages m
        where m.owner_id = ${ownerId} and m.direction = 'in' and not m.seen and ${inbox})
      group by 1
  `.execute(db);
  const of = new Map(rows.map((row) => [row.lane, row.count]));
  return {
    people: of.get('people') ?? 0,
    updates: of.get('updates') ?? 0,
    new: of.get('new') ?? 0,
  };
}

/** The tab each of these conversations is in. */
export async function lanesOf(db: Db, ownerId: string, chatIds: string[]) {
  const { rows } = await sql<{ id: string; lane: Lane }>`
    with c as (${chosen(ownerId)} and c.id = any(${chatIds}::uuid[]))
    select c.id, ${LANE} as lane from c
  `.execute(db);
  return new Map(rows.map((row) => [row.id, row.lane]));
}

/** One conversation of the owner, with its tab. */
async function one(db: Db, ownerId: string, chatId: string): Promise<Chosen | undefined> {
  const { rows } = await sql<Chosen>`
    with c as (${chosen(ownerId)} and c.id = ${chatId})
    select c.id, c.kind, c.last_at::text as at, c.notify, ${LANE} as lane from c
  `.execute(db);
  return rows[0];
}

type Body = {
  body_text: string;
  quote_start: number | null;
  signature_start: number | null;
  has_layout: boolean;
};

type ChatRow = Row &
  Body & {
    at: string;
    direction: 'in' | 'out';
    blind_copied: boolean;
  };

/** What a mail says itself. */
const said = (row: Body) =>
  visibleText(row.body_text, {
    quoteStart: row.quote_start,
    signatureStart: row.signature_start,
  });

const isLetter = (row: Body, text: string) =>
  row.has_layout ||
  text.length > LETTER_CHARS ||
  text.split('\n', LETTER_LINES + 1).length > LETTER_LINES;

/**
 * Who else a mail went to than its conversation is with, and who of those it left out. The
 * owner is in every one of his, so is named in neither.
 */
async function audiences(
  db: Db,
  messageIds: string[],
  members: Member[],
  owner: Acquaintances,
): Promise<Map<string, { added: Person[]; missing: Person[] }>> {
  const { rows } = await sql<{
    message_id: string;
    person_id: string | null;
    name: string | null;
    address: string;
  }>`
    select p.message_id, a.person_id, p.name, p.address
      from message_participants p
      join messages m on m.id = p.message_id
      left join person_addresses a on a.owner_id = m.owner_id and a.address_key = p.address_key
      where p.message_id = any(${messageIds}::uuid[]) and p.role <> 'reply-to'
      order by p.message_id, p.role, p.position
  `.execute(db);
  const among = new Set(members.map((member) => member.id));
  const found = new Map<string, { added: Person[]; missing: Person[] }>();
  for (const [id, list] of Map.groupBy(rows, (row) => row.message_id)) {
    const added = new Map<string, Person>();
    for (const row of list) {
      if (owner.mine(row.address) || (row.person_id && among.has(row.person_id))) continue;
      added.set(
        row.address,
        addressee(
          {
            name: row.name,
            address: row.address,
            ...(owner.knows(addressKey(row.address)) && { known: true as const }),
          },
          owner,
        ),
      );
    }
    const there = new Set(list.map((row) => row.person_id));
    found.set(id, {
      added: [...added.values()],
      missing: members.filter((member) => !there.has(member.id)).map((member) => member.person),
    });
  }
  return found;
}

/** Which mails of a conversation of several were answered in one of two, and by or to whom. */
async function asides(
  db: Db,
  ownerId: string,
  chatId: string,
  ids: string[],
  owner: Acquaintances,
) {
  // Only what that conversation would show: not one that was junked or binned.
  const { away } = await folders(db, ownerId);
  const { rows } = await sql<{ parent_id: string; chat_id: string; direction: 'in' | 'out' }>`
    select distinct on (m.parent_id) m.parent_id, m.chat_id, m.direction from messages m
      join chats c on c.id = m.chat_id and c.kind = 'direct'
      where m.owner_id = ${ownerId} and m.parent_id = any(${ids}::uuid[]) and m.chat_id <> ${chatId}
        and not ${away}
      order by m.parent_id, m.received_at desc
  `.execute(db);
  const members = await membersOf(
    db,
    rows.map((row) => row.chat_id),
    owner,
  );
  return new Map(
    rows.flatMap((row) => {
      const who = members.get(row.chat_id)?.[0]?.person;
      if (!who) return [];
      const outgoing = row.direction === 'out';
      return [[row.parent_id, { chatId: row.chat_id, who, outgoing }] as const];
    }),
  );
}

/** The latest answer he has begun to a mail of this conversation that is not on its way. */
async function begun(db: Db, ownerId: string, chatId: string) {
  const { rows } = await sql<{ id: string; formatted: boolean }>`
    select d.id, d.body_html is not null as formatted from drafts d
      join messages m on m.id = d.reply_to and m.chat_id = ${chatId}
      where d.owner_id = ${ownerId} and d.mode <> 'forward' and not exists (
        select 1 from outbox o where o.draft_id = d.id and o.state in ('queued', 'sending', 'unknown'))
      order by d.updated_at desc
      limit 1
  `.execute(db);
  return rows[0] ?? null;
}

/** The files each of these brought, in the order it brought them. */
async function filesOfMessages(db: Db, ownerId: string, ids: string[]) {
  const rows = await db
    .selectFrom('attachments as a')
    .innerJoin('messages as m', 'm.id', 'a.message_id')
    .select([
      'a.id',
      'a.message_id',
      'a.filename',
      'a.content_type',
      'a.size',
      'a.content_id',
      'a.placed',
      'm.has_html',
    ])
    .where('a.owner_id', '=', ownerId)
    .where('a.message_id', 'in', ids.length > 0 ? ids : [null])
    .orderBy(sql`string_to_array(a.part_id, '.')::int[]`)
    .execute();
  const found = new Map<string, Attachment[]>();
  for (const row of rows) {
    const list = found.get(row.message_id) ?? [];
    list.push({
      id: row.id,
      filename: row.filename,
      contentType: row.content_type,
      size: row.size,
      contentId: row.content_id,
      inBody: row.placed && row.has_html,
    });
    found.set(row.message_id, list);
  }
  return found;
}

/** Who sent each of these, and what was chosen about them. */
async function sendersOf(db: Db, ownerId: string, rows: ChatRow[]) {
  const keys = [...new Set(rows.flatMap((row) => (row.from_key ? [row.from_key] : [])))];
  const found = await db
    .selectFrom('person_addresses as a')
    .innerJoin('people as p', 'p.id', 'a.person_id')
    .select(['a.address_key', 'p.id', 'p.notify'])
    .where('a.owner_id', '=', ownerId)
    .where('a.address_key', 'in', keys.length > 0 ? keys : [null])
    .execute();
  return new Map(found.map((row) => [row.address_key, { personId: row.id, notify: row.notify }]));
}

/** The conversation of a thread's newest mail; null where none of it is in one yet. */
export async function placeInTalk(
  db: Db,
  ownerId: string,
  threadId: string,
): Promise<TalkPlace | null> {
  const shown = await shownOf(db, ownerId, { threadId }, 'inbox');
  const { rows } = await sql<{ id: string; chat_id: string }>`
    select m.id, m.chat_id from messages m
      where ${shown} and m.chat_id is not null
      order by m.received_at desc, m.id desc limit 1
  `.execute(db);
  const [newest] = rows;
  const chat = newest && (await one(db, ownerId, newest.chat_id));
  return chat ? { chatId: chat.id, lane: chat.lane, messageId: newest.id } : null;
}

/** A conversation's newest unread thread, else its newest, with the folder that lists it. */
export async function placeInDesk(
  db: Db,
  ownerId: string,
  chatId: string,
): Promise<DeskPlace | null> {
  const chat = await one(db, ownerId, chatId);
  if (!chat) return null;
  const shown = await shownOf(db, ownerId, { chatId }, 'inbox');
  const { rows } = await sql<{ thread_id: string }>`
    select m.thread_id from messages m where ${shown}
      order by (m.direction = 'in' and not m.seen) desc, m.received_at desc, m.id desc limit 1
  `.execute(db);
  const threadId = rows[0]?.thread_id;
  if (!threadId) return null;
  const { shows } = await folders(db, ownerId);
  // Updates has its own folder in Desk; everything else is found where it lies.
  const order: Folder[] = ['inbox', 'archive', 'sent', 'junk', 'trash'];
  if (chat.lane === 'updates') order.unshift('updates');
  const listed = await sql<Record<Folder, boolean>>`
    select ${sql.join(order.map((folder) => sql`bool_or(${shows[folder]}) as ${sql.ref(folder)}`))}
      from messages m where m.owner_id = ${ownerId} and m.thread_id = ${threadId}
  `.execute(db);
  const folder = order.find((known) => listed.rows[0]?.[known]) ?? 'inbox';
  return { folder, threadId };
}

export async function chatView(
  db: Db,
  ownerId: string,
  chatId: string,
  before: Cursor | null,
): Promise<ChatView | null> {
  const seq = await latestSeq(db, ownerId);
  const chat = await one(db, ownerId, chatId);
  if (!chat) return null;
  const shown = await shownOf(db, ownerId, { chatId }, 'inbox');
  const older = before
    ? sql`and (m.received_at, m.id) < (${before.at}::timestamptz, ${before.id}::uuid)`
    : sql``;
  const { rows } = await sql<ChatRow>`
    select ${columns}, m.received_at::text as at, m.direction, m.body_text, m.quote_start,
        m.signature_start, m.has_layout, m.blind_copied
      from messages m
      where ${shown} ${older}
      order by m.received_at desc, m.id desc
      limit ${PAGE + 1}
  `.execute(db);
  const page = rows.slice(0, PAGE).reverse();
  const ids = page.map((row) => row.id);
  const owner = await acquaintances(db, ownerId);
  const members = (await membersOf(db, [chatId], owner)).get(chatId) ?? [];
  const of = await recipients(db, ownerId, ids, LISTED, owner);
  const sends = await sendStates(db, ids);
  const several = chat.kind === 'group';
  const audience =
    several || chat.kind === 'direct'
      ? await audiences(db, ids, members, owner)
      : new Map<string, never>();
  const privately = several ? await asides(db, ownerId, chatId, ids, owner) : new Map();
  const senders = await sendersOf(db, ownerId, page);
  const attached = await filesOfMessages(db, ownerId, ids);
  const { rows: sizes } = await sql<{ topics: number; files: number }>`
    select
      (select count(distinct m.thread_id)::int from messages m where ${shown}) as topics,
      (select count(*)::int from attachments a join messages m on m.id = a.message_id
        where ${shown} and not (a.placed and m.has_html)) as files
  `.execute(db);
  const messages = page.map((row): ChatMessage => {
    const shown = summary(row, owner, of(row.id), sends.get(row.id));
    const text = said(row);
    const others = audience.get(row.id);
    const aside = privately.get(row.id);
    return {
      ...shown,
      subject: row.subject,
      files: attached.get(row.id) ?? [],
      outgoing: row.direction === 'out',
      text,
      ...(text !== row.body_text && { full: row.body_text }),
      letter: isLetter(row, text),
      blindCopied: row.blind_copied,
      sender: row.direction === 'out' ? null : (senders.get(row.from_key ?? '') ?? null),
      ...(others?.added.length && { added: others.added }),
      ...(several && others?.missing.length && { missing: others.missing }),
      ...(aside && { privately: aside }),
    };
  });
  const about = facts(chat.kind, rows[0], members);
  const oldest = page[0];
  return {
    id: chatId,
    kind: chat.kind,
    lane: chat.lane,
    notify: chat.notify,
    ...about,
    messages,
    earlier: rows.length > PAGE && oldest ? writeCursor({ at: oldest.at, id: oldest.id }) : null,
    noReply:
      chat.kind === 'update' &&
      about.members.some((member) => member.address !== null && isNoReply(member.address)),
    topics: sizes[0]?.topics ?? 0,
    files: sizes[0]?.files ?? 0,
    draft: await begun(db, ownerId, chatId),
    seq,
  };
}

/** The files of a conversation, the latest first; pictures a body shows are not among them. */
async function files(db: Db, ownerId: string, chatId: string) {
  if (!(await one(db, ownerId, chatId))) return null;
  const shown = await shownOf(db, ownerId, { chatId }, 'inbox');
  const { rows } = await sql<{
    id: string;
    filename: string;
    content_type: string;
    size: number;
    message_id: string;
    blob: string;
    part_id: string;
    at: Date;
  }>`
    select a.id, a.filename, a.content_type, a.size, a.part_id, m.id as message_id, m.blob,
        m.received_at as at
      from attachments a join messages m on m.id = a.message_id
      where ${shown} and not (a.placed and m.has_html)
      order by m.received_at desc, m.id, a.id
  `.execute(db);
  return rows;
}

export async function chatFiles(
  db: Db,
  ownerId: string,
  chatId: string,
): Promise<ChatFile[] | null> {
  const rows = await files(db, ownerId, chatId);
  return (
    rows?.map((row) => ({
      id: row.id,
      filename: row.filename,
      contentType: row.content_type,
      size: row.size,
      messageId: row.message_id,
      at: row.at.toISOString(),
    })) ?? null
  );
}

/** Where the bytes of each of those files are. */
export async function chatParts(db: Db, ownerId: string, chatId: string) {
  const rows = await files(db, ownerId, chatId);
  return (
    rows?.map((row) => ({ filename: row.filename, blob: row.blob, partId: row.part_id })) ?? null
  );
}

/** What a reply in a conversation answers when no message of it was picked. */
export async function replyTarget(db: Db, ownerId: string, chatId: string): Promise<string | null> {
  const { away } = await folders(db, ownerId);
  // The newest that came from somebody else and was not put away, else his newest.
  const { rows } = await sql<{ id: string }>`
    select m.id from messages m
      where m.owner_id = ${ownerId} and m.chat_id = ${chatId} and not ${away}
      order by (m.direction = 'in') desc, m.received_at desc, m.id desc
      limit 1
  `.execute(db);
  return rows[0]?.id ?? null;
}
