/** What the pages read. Every query is of one owner's mail and nobody else's. */
import { addressKey } from '@jodmai/core/address';
import type {
  Action,
  Folder,
  Listed,
  Marks,
  MessageView,
  Person,
  SendState,
  Summary,
  ThreadView,
} from '@jodmai/core/api';
import {
  hasFailed,
  imitations,
  impersonationSigns,
  listName,
  nameKeys,
  sameName,
} from '@jodmai/core/sender';
import type { Addr, Verdict } from '@jodmai/core/types';
import { type RawBuilder, sql } from 'kysely';
import type { Db } from '../db/client.ts';
import type { Derived, ParticipantRole } from '../db/schema.ts';
import { ownerAddresses } from '../ingest/derived.ts';
import { sendStates } from '../outbox/state.ts';
import { latestSeq } from './changes.ts';
import { readSettings } from './settings.ts';
import type { SpamState } from './spam.ts';

/** Messages of a conversation given at once; the rest come when asked for. */
const PAGE = 20;
/** Recipients named of each message in a conversation, and of one message alone. */
const LISTED = 10;
const LISTED_ALONE = 100;
/** Pictures a message may carry and still have them shown. */
const MOST_PICTURES = 100;
const MOST_PICTURE_BYTES = 20 * 1024 * 1024;

/** An id no row has, for a label the owner does not have yet. */
const NONE = '00000000-0000-0000-0000-000000000000';

/** Which of the owner's messages `m` each folder shows. */
export async function folders(db: Db, ownerId: string) {
  const rows = await db
    .selectFrom('labels')
    .select(['id', 'system'])
    .where('owner_id', '=', ownerId)
    .where('system', 'is not', null)
    .execute();
  const id = (system: string) => rows.find((row) => row.system === system)?.id ?? NONE;
  const has = (label: string) => sql<boolean>`exists (
    select 1 from message_labels l where l.message_id = m.id and l.label_id = ${id(label)})`;
  const junked = has('junk');
  const binned = has('trash');
  /** In the bin or junk: shown only there. */
  const away = sql<boolean>`(${junked} or ${binned})`;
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
  return { shows, away, junked, binned };
}

export type Row = {
  id: string;
  thread_id: string;
  from_addr: string | null;
  from_name: string | null;
  from_key: string | null;
  mine: boolean;
  verified: boolean;
  suspect: boolean;
  newcomer: boolean;
  list_id: string | null;
  derived: Derived;
  subject: string;
  preview: string;
  received_at: Date;
  seen: boolean;
  starred: boolean;
  imported: boolean;
  spf: Verdict;
  dkim: Verdict;
  dmarc: Verdict;
  spf_domain: string | null;
  dkim_domains: string[];
  spam: SpamState | null;
  attachments: number;
  in_folder: boolean;
  away: boolean;
};

/**
 * How many files the row of message `m` tells of: every part but the pictures its body shows,
 * which the open message lists apart. When the body is not shown, or has too many pictures to
 * show them, none is apart. The page groups by the same rule.
 */
// One pass over the mail's files: a stranger may attach hundreds, and every list counts them.
const FILES = sql`(select (count(*) - case
    when m.has_html and m.derived = 'done' and not m.too_complex and not m.unreadable
      and count(*) filter (where a.placed) <= ${sql.lit(MOST_PICTURES)}
      and coalesce(sum(a.size) filter (where a.placed), 0) <= ${sql.lit(MOST_PICTURE_BYTES)}
    then count(*) filter (where a.placed) else 0 end)::int
  from attachments a where a.message_id = m.id)`;

export const columns = sql`m.id, m.thread_id, m.from_addr, m.from_name, m.from_key, m.mine,
  m.verified, m.suspect, m.newcomer, m.list_id, m.derived, m.subject, m.preview, m.received_at, m.seen, m.starred,
  m.imported, m.spf, m.dkim, m.dmarc, m.spf_domain, m.dkim_domains, m.spam,
  ${FILES} as attachments`;

/** What the app calls the owner and itself: nobody else is shown by these. */
const RESERVED = ['You', 'Me', 'Jodmai'].flatMap(nameKeys);

/**
 * Who the owner knows: whose address he has written to, said he knows or given a name, and
 * whose names nobody else may wear. Asked anew each time, so that what he learns counts at
 * once.
 */
export async function acquaintances(db: Db, ownerId: string) {
  const rows = await db
    .selectFrom('people as p')
    .innerJoin('person_addresses as a', 'a.person_id', 'p.id')
    .select(['p.name', 'p.accepted', 'a.address_key'])
    .where('p.owner_id', '=', ownerId)
    .where((eb) =>
      eb.or([
        eb('p.known', '=', true),
        eb('p.accepted', '=', true),
        eb('p.name_locked', '=', true),
      ]),
    )
    .execute();
  const owner = await db
    .selectFrom('users')
    .select('name')
    .where('id', '=', ownerId)
    .executeTakeFirst();
  const named = new Map<string, { name: string; addresses: Set<string> }>();
  const known = new Set<string>();
  const accepted = new Set<string>();
  for (const row of rows) {
    known.add(row.address_key);
    if (row.accepted) accepted.add(row.address_key);
    for (const key of row.name.trim().length < 2 ? [] : nameKeys(row.name)) {
      const person = named.get(key) ?? { name: row.name, addresses: new Set<string>() };
      named.set(key, person);
      person.addresses.add(row.address_key);
    }
  }
  // His full name: a first name alone is many people's.
  const full = owner?.name.trim() ?? '';
  const his = [...RESERVED, ...(/\s/.test(full) ? nameKeys(full) : [])];
  const own = await db
    .selectFrom('addresses')
    .select('address')
    .where('owner_id', '=', ownerId)
    .execute();
  const domains = new Set(
    [...known, ...own.map((row) => row.address)].map((one) => one.slice(one.lastIndexOf('@') + 1)),
  );
  return {
    /** The address is one of the owner's. */
    mine: await ownerAddresses(db, ownerId),
    /** The domain of his or of somebody he knows that the address is made to be taken for. */
    imitated: imitations(domains),
    /** He has written to it, said he knows it or named it. */
    knows: (key: string) => known.has(key),
    /** He has said he knows it. */
    accepts: (key: string) => accepted.has(key),
    /** The name is what he, or the app, is called. */
    reserved: (keys: string[]) => sameName(keys, his),
    /** The name of somebody he knows, but not at this address. */
    elsewhere(keys: string[], address: string): string | null {
      const person = keys.map((key) => named.get(key)).find((found) => found !== undefined);
      return person && !person.addresses.has(address) ? person.name : null;
    },
  };
}

export type Acquaintances = Awaited<ReturnType<typeof acquaintances>>;

/** Marks the recipients whose address the owner knows, or that are his own. */
export async function knownMarks(db: Db, ownerId: string) {
  const owner = await acquaintances(db, ownerId);
  return <T extends Addr>(list: T[]): (T & { known?: true })[] =>
    list.map((one) =>
      owner.knows(addressKey(one.address)) || owner.mine(one.address)
        ? { ...one, known: true }
        : one,
    );
}

/** A recipient as named, unless the name is an address or the owner's and theirs is not. */
export function addressee(person: Person, owner: Acquaintances): Person {
  const { name, address } = person;
  if (!name || !address || owner.mine(address)) return person;
  const posing =
    impersonationSigns({ from: { name, address } }).includes('name_address_mismatch') ||
    owner.reserved(nameKeys(name));
  return posing ? { name: null, address } : person;
}

/**
 * What a message's sender is to the owner: its marks, and the name it may go by. A name is
 * the sender's own claim. One that passes him off as somebody else never stands as his name.
 */
type Judgement = {
  from: Person;
  marks: Marks;
  /** It passes itself off: as somebody he knows, or as him. */
  imitation: boolean;
  /** Its sender check failed. */
  failed: boolean;
};

export function judge(row: Row, owner: Acquaintances): Judgement {
  const you = row.mine && row.verified;
  const address = row.from_addr;
  // A list's rewrite, believed only with its List-Id and a passed check.
  const listed =
    row.verified && row.list_id !== null && row.from_name ? listName(row.from_name) : null;
  const name = listed ?? row.from_name;
  const key = row.from_key ?? '';
  const signs =
    you || !address ? [] : impersonationSigns({ from: { address, ...(name && { name }) } });
  // A sender who passed the check: his word about an address he knows counts for its name.
  const accepted = row.verified && owner.accepts(key);
  // A check that failed is not put right by knowing the address it claims.
  const failed =
    !you &&
    !row.imported &&
    address !== null &&
    hasFailed(
      {
        spf: row.spf,
        dkim: row.dkim,
        dmarc: row.dmarc,
        ...(row.spf_domain && { spfDomain: row.spf_domain }),
        dkimDomains: row.dkim_domains,
      },
      address,
    );
  // Claiming to be him, to our own receiver, which writes a verdict on all it takes in: a
  // mail without one is a forgery or a fault. One imported is only unverified.
  const forged = row.mine && !row.verified && !row.imported;
  const unusualAddress = signs.includes('lookalike_domain');

  const keys = you || accepted || !name ? [] : nameKeys(name);
  const posesAsAddress = !accepted && signs.includes('name_address_mismatch');
  // A domain registered to be mistaken passes its own checks.
  const looksLike = you || accepted || !address ? null : owner.imitated(address);
  const posesAsOwner = owner.reserved(keys);
  const posesAs = posesAsOwner || row.mine ? null : owner.elsewhere(keys, key);
  // Under somebody's name from an address not his: perhaps his new one, if the check passed.
  const doubtful = !row.verified || failed || unusualAddress;
  const imitation =
    posesAsAddress ||
    looksLike !== null ||
    (doubtful && (posesAs !== null || (posesAsOwner && !row.mine)));

  const from: Person =
    posesAsAddress || posesAsOwner || posesAs !== null || looksLike !== null
      ? {
          name: null,
          address,
          ...(looksLike !== null && { looksLike }),
          ...(imitation && name && { claimed: name }),
          ...(!imitation && posesAs !== null && { notTheirs: posesAs }),
        }
      : {
          name,
          address,
          // Beside a list's rewrite its address always stands, and beside a name that shows
          // another one, or his own, whatever he has said of the sender.
          ...(row.verified &&
            !listed &&
            owner.knows(key) &&
            addressee({ name, address }, owner).name !== null && { known: true as const }),
        };
  // An unusual address is only unusual, until the check fails as well.
  const passesOff = imitation || forged || (unusualAddress && !row.verified && !accepted);
  return {
    from,
    imitation: passesOff,
    failed,
    marks: {
      you,
      unverified: !row.verified,
      // Kept from an export: his word that he knows the sender ends it.
      suspicious: passesOff || failed || (row.suspect && !accepted),
      unusualAddress,
      newInThread: row.newcomer,
      attention: row.derived === 'attention',
    },
  };
}

/** What the screen would say of one message's sender; for what is said of it elsewhere. */
export async function judgeMessage(db: Db, ownerId: string, messageId: string) {
  const owner = await acquaintances(db, ownerId);
  const { rows } = await sql<Row>`
    select ${columns} from messages m where m.owner_id = ${ownerId} and m.id = ${messageId}
  `.execute(db);
  const row = rows[0];
  return row && { ...judge(row, owner), knows: owner.knows };
}

export type Cursor = { at: string; id: string };

/** A cursor is opaque to the page: where the page before it ended. */
export const writeCursor = ({ at, id }: Cursor) => Buffer.from(`${at}|${id}`).toString('base64url');

export async function listThreads(
  db: Db,
  ownerId: string,
  folder: Folder,
  { cursor, limit }: { cursor: Cursor | null; limit: number },
): Promise<{ items: Listed[]; next: Cursor | null; seq: number }> {
  // Read before the rows: what arrives in between is then newer than the number, and no action
  // taken on this list touches it.
  const seq = await latestSeq(db, ownerId);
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
  const owner = await acquaintances(db, ownerId);
  const byThread = Map.groupBy(rows, (row) => row.thread_id);
  const apart = folder === 'junk' || folder === 'trash';
  const blocked = folder === 'junk' ? await blockedSenders(db, ownerId) : null;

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
      if (!people.has(key)) people.set(key, { ...judge(row, owner).from, you });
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
        marks: judge(latest, owner).marks,
        ...(blocked?.has(latest.from_key ?? '') && { blocked: true as const }),
      },
    ];
  });
  const next = threads.length > limit ? (page.at(-1) as Cursor) : null;
  return { items, next, seq };
}

/** The addresses of those he blocked: where their mail is listed in Spam, it says why. */
export async function blockedSenders(db: Db, ownerId: string): Promise<Set<string>> {
  const rows = await db
    .selectFrom('person_addresses as a')
    .innerJoin('people as p', 'p.id', 'a.person_id')
    .select('a.address_key')
    .where('a.owner_id', '=', ownerId)
    .where('p.blocked', '=', true)
    .execute();
  return new Set(rows.map((row) => row.address_key));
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
  return {
    inbox: await count('inbox'),
    updates: await count('updates'),
    junk: await count('junk'),
  };
}

/** Who each message went to: so many of them named, the rest counted. */
export async function recipients(
  db: Db,
  ownerId: string,
  messageIds: string[],
  most: number,
  owner: Acquaintances,
) {
  const { rows } = await sql<{
    message_id: string;
    role: ParticipantRole;
    name: string | null;
    address: string;
    total: number;
  }>`
    select message_id, role, name, address, total from (
      select message_id, role, name, address, position,
          count(*) over (partition by message_id, role)::int as total,
          row_number() over (partition by message_id, role order by position) as nth
        from message_participants
        where owner_id = ${ownerId} and message_id = any(${messageIds}::uuid[]) and role <> 'from'
    ) p where nth <= ${most} order by message_id, position
  `.execute(db);
  const byMessage = Map.groupBy(rows, (row) => row.message_id);
  return (messageId: string) => {
    const lists: Record<ParticipantRole, Person[]> = {
      from: [],
      to: [],
      cc: [],
      bcc: [],
      'reply-to': [],
    };
    const totals = new Map<ParticipantRole, number>();
    for (const { role, name, address, total } of byMessage.get(messageId) ?? []) {
      lists[role].push(addressee({ name, address }, owner));
      totals.set(role, total);
    }
    let unlisted = 0;
    for (const [role, total] of totals) unlisted += total - lists[role].length;
    return { to: lists.to, cc: lists.cc, bcc: lists.bcc, replyTo: lists['reply-to'], unlisted };
  };
}

export function summary(
  row: Row,
  owner: Acquaintances,
  { to, cc, unlisted }: { to: Person[]; cc: Person[]; unlisted: number },
  send?: SendState,
): Summary {
  const { from, marks } = judge(row, owner);
  const spam = row.spam?.marked && !row.spam.dismissed ? (row.spam.reasons ?? []) : null;
  return {
    ...(send && { send }),
    ...(spam && { spam }),
    id: row.id,
    from,
    marks,
    to,
    cc,
    unlisted,
    at: row.received_at.toISOString(),
    preview: row.preview,
    seen: row.seen,
    starred: row.starred,
    attachments: row.attachments,
  };
}

/**
 * A page of a conversation, the newest first; what is in junk or the bin shows only when
 * read from there.
 */
/** A conversation of either layout: one of Desk's threads, or one of Talk's chats. */
type Conversation = { threadId: string } | { chatId: string };

/**
 * Which messages `m` of a conversation its view in a folder shows: the junk or the binned in
 * those, in every other what is in neither, and all of it where none of it is so. What the
 * owner does to the conversation there means these. `upTo` leaves out what came after.
 *
 * For an action that puts mail away, whether any of it is here is asked as if that had not
 * happened yet: a second press would else find nothing left, and take the whole conversation.
 */
export async function shownOf(
  db: Db,
  ownerId: string,
  of: Conversation,
  folder: Folder,
  upTo?: number,
  action?: Action,
): Promise<RawBuilder<boolean>> {
  const { shows, away, junked, binned } = await folders(db, ownerId);
  const here = folder === 'junk' || folder === 'trash' ? shows[folder] : sql`not ${away}`;
  const wasHere =
    action === 'trash'
      ? folder === 'junk'
        ? junked
        : sql`not ${junked}`
      : action === 'junk'
        ? sql`not ${binned}`
        : here;
  const came = upTo === undefined ? sql`true` : sql`m.created_seq <= ${upTo}`;
  const one = 'chatId' in of ? sql`m.chat_id = ${of.chatId}` : sql`m.thread_id = ${of.threadId}`;
  const mine = sql<boolean>`m.owner_id = ${ownerId} and ${one} and ${came}`;
  const { rows } = await sql<{ some: boolean }>`
    select exists (select 1 from messages m where ${mine} and ${wasHere}) as some
  `.execute(db);
  return rows[0]?.some ? sql<boolean>`${mine} and ${here}` : mine;
}

export async function threadView(
  db: Db,
  ownerId: string,
  threadId: string,
  folder: Folder,
  before: Cursor | null,
): Promise<ThreadView | null> {
  // Before the rows, as for a list.
  const seq = await latestSeq(db, ownerId);
  const shown = await shownOf(db, ownerId, { threadId }, folder);
  const older = before
    ? sql`and (m.received_at, m.id) < (${before.at}::timestamptz, ${before.id}::uuid)`
    : sql``;
  const { rows } = await sql<Row & { at: string }>`
    select ${columns}, m.received_at::text as at from messages m
      where ${shown} ${older}
      order by m.received_at desc, m.id desc
      limit ${PAGE + 1}
  `.execute(db);
  const newest = rows[0];
  if (!newest) return null;
  const page = rows.slice(0, PAGE).reverse();
  const owner = await acquaintances(db, ownerId);
  const of = await recipients(
    db,
    ownerId,
    page.map((row) => row.id),
    LISTED,
    owner,
  );
  const oldest = page[0] as (typeof page)[number];
  const labelled = await db
    .selectFrom('message_labels as ml')
    .innerJoin('labels as l', 'l.id', 'ml.label_id')
    .select('ml.label_id')
    .distinct()
    .where('l.system', 'is', null)
    .where(
      'ml.message_id',
      'in',
      page.map((row) => row.id),
    )
    .execute();
  const sends = await sendStates(
    db,
    page.map((row) => row.id),
  );
  return {
    id: threadId,
    subject: newest.subject,
    messages: page.map((row) => summary(row, owner, of(row.id), sends.get(row.id))),
    earlier: rows.length > PAGE ? writeCursor({ at: oldest.at, id: oldest.id }) : null,
    seq,
    labels: labelled.map((row) => row.label_id),
    starred: page.some((row) => row.starred),
  };
}

/** A message as stored. */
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
      html: string | null;
      too_complex: boolean;
      unreadable: boolean;
      automated: boolean;
      list_unsubscribe: boolean;
      seen_before: boolean;
    }
  >`
    select ${columns}, m.blob, m.sent_at, m.date_text, m.body_text, m.quote_start, m.signature_start,
        m.has_html, m.html, m.too_complex, m.unreadable, m.automated, m.list_unsubscribe,
        exists (select 1 from messages e where e.owner_id = m.owner_id and e.from_key = m.from_key
          and e.received_at < m.received_at) as seen_before
      from messages m where m.owner_id = ${ownerId} and m.id = ${id}
  `.execute(db);
  const row = rows[0];
  if (!row) return null;
  const owner = await acquaintances(db, ownerId);
  const of = await recipients(db, ownerId, [id], LISTED_ALONE, owner);
  const attachments = await db
    .selectFrom('attachments')
    .select(['id', 'filename', 'content_type', 'size', 'content_id', 'placed'])
    .where('owner_id', '=', ownerId)
    .where('message_id', '=', id)
    .orderBy(sql`string_to_array(part_id, '.')::int[]`)
    .execute();
  const { to, cc, bcc, replyTo, unlisted } = of(id);
  const send = (await sendStates(db, [row.id])).get(row.id);
  const { attachments: _, ...rest } = summary(row, owner, { to, cc, unlisted }, send);
  const judged = judge(row, owner);
  const sender = await db
    .selectFrom('person_addresses as a')
    .innerJoin('people as p', 'p.id', 'a.person_id')
    .select(['p.id', 'p.notify', 'p.images_allowed'])
    .where('a.owner_id', '=', ownerId)
    .where('a.address_key', '=', row.from_key)
    .executeTakeFirst();
  // Those the HTML shows: the page loads them by itself. A file only attached is asked for.
  const pictures = attachments.filter((a) => a.placed);
  // What is put away as spam or binned asks nothing of anybody until he says so.
  const away = await db
    .selectFrom('message_labels as ml')
    .innerJoin('labels as l', 'l.id', 'ml.label_id')
    .select('l.id')
    .where('ml.message_id', '=', id)
    .where('l.system', 'in', ['junk', 'trash'])
    .executeTakeFirst();
  const view: Omit<MessageView, 'html' | 'linksOff' | 'tooComplex'> = {
    ...rest,
    threadId: row.thread_id,
    subject: row.subject,
    bcc,
    replyTo,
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
      inBody: a.placed,
    })),
    picturesTooLarge: tooManyPictures(pictures.length, sum(pictures)),
    // Whom a choice about notifications would be for; nobody for his own mail, nor for one
    // that only claims to be from them: "never" there would silence the real sender.
    sender:
      sender && !rest.marks.you && !rest.marks.suspicious
        ? { personId: sender.id, notify: sender.notify }
        : null,
    auth: { spf: row.spf, dkim: row.dkim, dmarc: row.dmarc, verified: row.verified },
    acceptable:
      sender && rest.marks.suspicious && !judged.failed && row.verified && !row.mine
        ? sender.id
        : null,
    firstContact: !row.mine && !row.seen_before && !owner.knows(row.from_key ?? ''),
    repliesElsewhere:
      row.list_id === null && !row.automated && !row.mine
        ? elsewhere(row.from_addr, replyTo)
        : null,
    unsubscribable: row.list_unsubscribe && !row.mine && !rest.marks.suspicious,
    // His word on a sender holds only for mail that is that sender's.
    picturesAllowed:
      !rest.marks.suspicious &&
      !away &&
      (!(await readSettings(db, ownerId)).blockImages ||
        (row.verified && !row.mine && sender?.images_allowed === true)),
  };
  return {
    view,
    blob: row.blob,
    html: row.unreadable ? null : row.html,
    tooComplex: row.too_complex,
  };
}

/** The first address of `replyTo` under another domain than the sender's. */
const elsewhere = (from: string | null, replyTo: Person[]) => {
  const domain = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  if (!from) return null;
  return (
    replyTo.find((one) => one.address && domain(one.address) !== domain(from))?.address ?? null
  );
};

const sum = (parts: { size: number }[]) => parts.reduce((total, part) => total + part.size, 0);
export const tooManyPictures = (count: number, bytes: number) =>
  count > MOST_PICTURES || bytes > MOST_PICTURE_BYTES;
