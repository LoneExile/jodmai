/**
 * Hangs one mail under the mail it answers and keeps the threads that follow from that.
 * Only what the mail's own ids, citations and subject name is looked at, and a bounded
 * number of those, so that no flood of mail makes the next one expensive.
 *
 * Where a mail hangs follows from the mails and the times they were received, not from the
 * order they are indexed in: one that is indexed late sends those it bears on back here.
 * Callers hold the owner's indexing lock.
 */
import { untagged } from '@jodmai/core/address';
import { isReplyOrForward } from '@jodmai/core/subject';
import {
  adopts,
  answeredAmong,
  membersOf,
  newcomers,
  receivedBefore,
  THREAD_LIMITS,
  type ThreadMail,
  takingPart,
} from '@jodmai/core/thread';
import { type RawBuilder, type Selectable, sql } from 'kysely';
import type { Db } from '../db/client.ts';
import type { DB } from '../db/schema.ts';
import { assignThread, refreshChats } from './chats.ts';

type Node = ThreadMail & {
  id: string;
  threadId: string;
  parentId: string | null;
  answersId: string | null;
  subject: string;
  topic: string;
  newcomer: boolean;
  open: boolean;
  severed: boolean;
  /** The change that brought it: what was there when something else happened. */
  createdSeq: number;
};

type Context = {
  trx: Db;
  ownerId: string;
  /** The owner's addresses as listed; a plus tag on one is also the owner's. */
  owned: string[];
  isOwner: (address: string) => boolean;
};

const COLUMNS = [
  'id',
  'thread_id',
  'parent_id',
  'answers_id',
  'fingerprint',
  'received_at',
  'message_id',
  'wire_id',
  'in_reply_to',
  'refs',
  'from_key',
  'direction',
  'mine',
  'verified',
  'subject',
  'topic',
  'newcomer',
  'open',
  'created_seq',
  'severed',
] as const;

const DAY = 86_400_000;
const later = (date: Date, days: number) => new Date(date.getTime() + days * DAY);

const mails = ({ trx, ownerId }: Context) =>
  trx.selectFrom('messages').select(COLUMNS).where('owner_id', '=', ownerId);

type Row = Pick<Selectable<DB['messages']>, (typeof COLUMNS)[number]>;

async function nodes({ trx, isOwner }: Context, rows: Row[]): Promise<Node[]> {
  if (rows.length === 0) return [];
  const participants = await trx
    .selectFrom('message_participants')
    .select(['message_id', 'address_key'])
    .where(
      'message_id',
      'in',
      rows.map((row) => row.id),
    )
    .where('role', 'in', ['to', 'cc', 'bcc'])
    .execute();
  const to = new Map<string, string[]>();
  for (const { message_id, address_key } of participants) {
    const list = to.get(message_id);
    if (list) list.push(address_key);
    else to.set(message_id, [address_key]);
  }
  return rows.map((row) => {
    const own = row.direction === 'out';
    const recipients = to.get(row.id) ?? [];
    return {
      id: row.id,
      key: row.fingerprint,
      receivedAt: row.received_at,
      ids: [row.message_id, row.wire_id].filter((id) => id !== null),
      // The one answered first: In-Reply-To, then the references from the nearest.
      cites: [...new Set([...row.in_reply_to, ...row.refs.toReversed()])],
      from: row.from_key,
      recipients: own ? recipients.filter((address) => !isOwner(address)) : recipients,
      own,
      mine: row.mine,
      failed: !row.verified,
      threadId: row.thread_id,
      parentId: row.parent_id,
      answersId: row.answers_id,
      subject: row.subject,
      topic: row.topic,
      newcomer: row.newcomer,
      open: row.open,
      severed: row.severed,
      createdSeq: row.created_seq,
    };
  });
}

const find = async (context: Context, id: string) =>
  (await nodes(context, await mails(context).where('id', '=', id).execute()))[0];

const inThread = async (context: Context, threadId: string) =>
  nodes(
    context,
    await mails(context)
      .where('thread_id', '=', threadId)
      .limit(THREAD_LIMITS.thread + 1)
      .execute(),
  );

const byReceipt = (a: ThreadMail, b: ThreadMail) => (receivedBefore(a, b) ? -1 : 1);

/** Those of these addresses the owner has written to or accepted. */
async function knownAmong(
  { trx, ownerId }: Context,
  addresses: (string | null)[],
): Promise<Set<string>> {
  const wanted = [...new Set(addresses)].filter((address) => address !== null);
  if (wanted.length === 0) return new Set();
  const rows = await trx
    .selectFrom('person_addresses as a')
    .innerJoin('people as p', 'p.id', 'a.person_id')
    .select('a.address_key')
    .where('a.owner_id', '=', ownerId)
    .where('a.address_key', 'in', wanted)
    .where((eb) => eb.or([eb('p.known', '=', true), eb('p.accepted', '=', true)]))
    .execute();
  return new Set(rows.map((row) => row.address_key));
}

/**
 * The first few senders who claim an id, or cite it, each found by stepping along the
 * index past the one before: what one of them sent makes no difference to the cost.
 */
async function sendersOf(
  { trx, ownerId }: Context,
  table: 'messages' | 'message_citations',
  id: string,
): Promise<string[]> {
  const from = sql.table(table);
  const column = sql.ref(table === 'messages' ? 'message_id' : 'cited_id');
  const { rows } = await sql<{ key: string }>`
    with recursive senders (key) as (
      (select from_key from ${from}
        where owner_id = ${ownerId} and ${column} = ${id} and from_key is not null
        order by from_key limit 1)
      union all
      select next.from_key from senders cross join lateral (
        select from_key from ${from}
          where owner_id = ${ownerId} and ${column} = ${id} and from_key > senders.key
          order by from_key limit 1
      ) as next
    )
    select key from senders limit ${THREAD_LIMITS.senders}
  `.execute(trx);
  return rows.map((row) => row.key);
}

const each = (values: (string | null)[]) => [...new Set(values)].filter((value) => value !== null);

/** A few claims of an id from each of these senders, those that passed the check first. */
async function claimsBy(
  { trx, ownerId }: Context,
  id: string,
  mail: Node,
  senders: string[],
  when: RawBuilder<unknown>,
): Promise<Row[]> {
  if (senders.length === 0) return [];
  const { rows } = await sql<Row>`
    select claim.* from unnest(${senders}::text[]) as sender (key)
    cross join lateral (
      select ${sql.join(COLUMNS.map((column) => sql.ref(column)))} from messages
        where owner_id = ${ownerId} and message_id = ${id} and from_key = sender.key
          and id <> ${mail.id} and ${when}
        order by verified desc, received_at
        limit ${THREAD_LIMITS.perSender}
    ) as claim
  `.execute(trx);
  return rows;
}

/**
 * The id of mail removed for good is not up for grabs. Its own sender, passing the check, may
 * claim it again; another's claim counts only between two mails that were already here.
 */
async function unremoved(
  { trx, ownerId }: Context,
  id: string,
  claims: Row[],
  citing: Node,
): Promise<Row[]> {
  if (claims.length === 0) return claims;
  const removed = await trx
    .selectFrom('removed_ids')
    .select(['from_key', 'removed_seq'])
    .where('owner_id', '=', ownerId)
    .where('message_id', '=', id)
    .execute();
  if (removed.length === 0) return claims;
  const since = Math.min(...removed.map((one) => one.removed_seq));
  return claims.filter(
    (claim) =>
      (claim.created_seq <= since && citing.createdSeq <= since) ||
      (claim.verified && removed.some((one) => one.from_key === claim.from_key)),
  );
}

/**
 * The mails claiming an id, received before `mail` or after it, earliest first. Whoever
 * the mail has to do with is always looked at, so that no number of claims by others can
 * push one out.
 */
async function claimants(
  context: Context,
  id: string,
  mail: Node,
  side: 'before' | 'after',
): Promise<Node[]> {
  const before = side === 'before';
  // Only a mail this one was written to, one of its own sender's, or for the owner's mail
  // another of the owner's, can take it later, and only one that passed the check: ask for
  // no others.
  const senders = before
    ? each([...(await sendersOf(context, 'messages', id)), mail.from, ...mail.recipients])
    : each([mail.from, ...mail.recipients, ...(mail.own ? context.owned : [])]);
  const when = before
    ? sql`received_at <= ${mail.receivedAt}`
    : sql`received_at >= ${mail.receivedAt} and verified`;
  const rows = await claimsBy(context, id, mail, senders, when);

  // The provider's id of the owner's sent mail, and claims by mail with no sender.
  const others = () =>
    mails(context)
      .where('id', '!=', mail.id)
      .where('received_at', before ? '<=' : '>=', mail.receivedAt)
      .orderBy('received_at')
      .limit(THREAD_LIMITS.perSender);
  rows.push(...(await others().where('wire_id', '=', id).execute()));
  if (before) {
    const unsigned = others().where('message_id', '=', id).where('from_key', 'is', null);
    rows.push(...(await unsigned.execute()));
  }
  const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
  return (await nodes(context, await unremoved(context, id, unique, mail)))
    .filter((other) => receivedBefore(other, mail) === before)
    .sort(byReceipt);
}

/** Whether a stranger started a thread: a reply without headers never joins one he did. */
async function byStranger(context: Context, starter: Node): Promise<boolean> {
  return isStranger(starter, await knownAmong(context, [starter.from]));
}

function isStranger(starter: Node, known: Set<string>): boolean {
  if (starter.own) return false;
  // A From line that failed the check says nothing about who it is.
  if (starter.failed) return true;
  if (starter.mine) return false;
  return starter.from === null || !known.has(starter.from);
}

/**
 * For a reply that names no mail we hold: a mail of its subject, in the 30 days before it,
 * in a thread that no stranger started and where its sender (of the owner's mail: a
 * recipient) takes part. Of several threads one the owner wrote in, or whose starter the
 * reply is from or to, goes before the others; else the latest.
 */
async function bySubject(context: Context, mail: Node): Promise<Node | null> {
  if (mail.failed || !mail.topic || !isReplyOrForward(mail.subject)) return null;
  const others = mail.own ? mail.recipients : mail.from === null ? [] : [mail.from];
  if (others.length === 0) return null;
  const rows = await mails(context)
    .where('topic', '=', mail.topic)
    // No stranger's thread is read, so strangers cannot fill the places.
    .where('open', '=', true)
    .where('received_at', '>=', later(mail.receivedAt, -THREAD_LIMITS.subjectDays))
    .where('received_at', '<=', mail.receivedAt)
    .where('id', '!=', mail.id)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('message_participants as p')
          .select('p.message_id')
          .whereRef('p.message_id', '=', 'messages.id')
          .where('p.role', '!=', 'reply-to')
          .where('p.address_key', 'in', others),
      ),
    )
    .orderBy('received_at', 'desc')
    .orderBy('fingerprint', 'desc')
    .limit(THREAD_LIMITS.subjectMails)
    .execute();
  const candidates = (await nodes(context, rows)).filter((c) => receivedBefore(c, mail));

  const stored = new Map<string, Node[]>();
  /** By starter, since what is one thread now may have been two when the reply came. */
  const judged = new Map<
    string,
    { verdict: 'preferred' | 'possible' | 'no'; members: Set<string> }
  >();
  let possible: Node | null = null;
  for (const candidate of candidates) {
    let thread = stored.get(candidate.threadId);
    if (!thread) {
      thread = await inThread(context, candidate.threadId);
      stored.set(candidate.threadId, thread);
    }
    // The thread as it stood when the reply came: what was received before it.
    const earlier = new Map(
      thread
        .filter((other) => other.id !== mail.id && receivedBefore(other, mail))
        .map((other) => [other.id, other]),
    );
    const top = (from: Node) => {
      let at = from;
      for (let steps = 0; steps < earlier.size; steps++) {
        const up = at.parentId === null ? undefined : earlier.get(at.parentId);
        if (!up) break;
        at = up;
      }
      return at;
    };
    const starter = top(candidate);
    let known = judged.get(starter.id);
    if (!known) {
      if (judged.size === THREAD_LIMITS.subjectThreads) break;
      const tree = [...earlier.values()].filter((other) => top(other).id === starter.id);
      const members = membersOf(tree, starter);
      if ((await byStranger(context, starter)) || !others.some((a) => members.has(a))) {
        known = { verdict: 'no', members };
      } else {
        const preferred =
          tree.some((other) => other.own) ||
          starter.from === mail.from ||
          (!starter.mine && starter.from !== null && mail.recipients.includes(starter.from));
        known = { verdict: preferred ? 'preferred' : 'possible', members };
      }
      judged.set(starter.id, known);
    }
    const { verdict, members } = known;
    // Somebody who takes no part may sit in a conversation; his subject does not become its own.
    if (!candidate.own && (candidate.failed || !members.has(candidate.from ?? ''))) continue;
    // The candidates come latest first.
    if (verdict === 'preferred') return candidate;
    if (verdict === 'possible') possible ??= candidate;
  }
  return possible;
}

async function parentOf(context: Context, mail: Node): Promise<Node | null> {
  // The owner's own reply knows what it answers and needs no header.
  if (mail.answersId) return (await find(context, mail.answersId)) ?? null;
  const cites = mail.cites.slice(0, THREAD_LIMITS.cites);
  for (const id of cites) {
    const claims = await claimants(context, id, mail, 'before');
    if (claims.length === 0) continue;
    const acquainted = await knownAmong(
      context,
      claims.map((claim) => claim.from),
    );
    const chosen = answeredAmong(mail, claims, {
      isOwner: context.isOwner,
      isKnown: (address) => acquainted.has(address),
    });
    if (chosen === 'ambiguous') return null;
    if (chosen) return chosen;
  }
  const subject = await bySubject(context, mail);
  if (subject) return subject;
  // Nothing it could hang under was here when it came: one that arrived after that may.
  return lateParent(context, mail);
}

export async function newThread(
  trx: Db,
  ownerId: string,
  mail: { topic: string; receivedAt: Date },
): Promise<string> {
  const { id } = await trx
    .insertInto('threads')
    .values({
      owner_id: ownerId,
      subject_norm: mail.topic,
      participant_key: '',
      last_at: mail.receivedAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

/** The mail `mail` hangs under, and what that hangs under, as far as `up` allows. */
function lineOf(thread: Map<string, Node>, mail: Node, up = (_below: Node, _above: Node) => true) {
  const line = [mail];
  for (let at = mail; line.length <= thread.size; ) {
    const above = thread.get(at.parentId ?? '');
    if (!above || !up(at, above)) break;
    line.push(above);
    at = above;
  }
  return line;
}

/**
 * The parts of a thread that a mail received late has joined: what hangs together by mails
 * that came in turn, each with the mail at its top first. `all` is in order of receipt.
 */
function sidesOf(all: Node[]): Node[][] {
  const thread = new Map(all.map((mail) => [mail.id, mail]));
  const inTurn = (below: Node, above: Node) => receivedBefore(above, below);
  const sides = new Map<string, Node[]>();
  for (const mail of all) {
    const top = lineOf(thread, mail, inTurn).at(-1) as Node;
    const side = sides.get(top.id) ?? [];
    sides.set(top.id, side);
    side.push(mail);
  }
  return [...sides.values()];
}

/** Whether a mail is new where it hangs, going by what it hangs under alone. */
async function newWhereItHangs(context: Context, mail: Node): Promise<boolean> {
  const thread = new Map((await inThread(context, mail.threadId)).map((m) => [m.id, m]));
  const line = lineOf(thread, mail).toReversed();
  const known = await knownAmong(
    context,
    line.map((m) => m.from),
  );
  const kept = await keptOf(context, mail.threadId);
  return newcomers(line, line[0] as Node, [], (address) => known.has(address), kept).has(mail.key);
}

/**
 * The first mail to arrive after `mail` that may take it under itself. None that would
 * carry the owner's mail off: what he wrote stays where it was, so a mail that came after
 * it takes nothing it hangs on. None that is itself new where it hangs: whoever takes no
 * part brings nothing with him.
 */
async function lateParent(context: Context, mail: Node): Promise<Node | null> {
  const cites = mail.cites.slice(0, THREAD_LIMITS.cites);
  if (cites.length === 0) return null;
  const thread = new Map((await inThread(context, mail.threadId)).map((m) => [m.id, m]));
  const owners = [...branch(thread, mail.id)]
    .map((id) => thread.get(id) as Node)
    .filter((m) => m.own);
  const carriesOff = (claimant: Node) =>
    !claimant.own && owners.some((own) => receivedBefore(own, claimant));
  let first: Node | null = null;
  for (const id of cites) {
    for (const claimant of await claimants(context, id, mail, 'after')) {
      if (first && !receivedBefore(claimant, first)) break;
      if (!adopts(claimant, mail) || carriesOff(claimant)) continue;
      if (await newWhereItHangs(context, claimant)) continue;
      // One that joins this mail's conversation by its subject hangs in it, not above it.
      // Taken as the parent first, it would make the conversation a stranger's, and closed.
      const joins = !claimant.parentId && (await bySubject(context, claimant));
      if (joins && joins.threadId === mail.threadId) continue;
      first = claimant;
      break;
    }
  }
  return first;
}

/** Who took part in a thread when mail of it was removed for good, if any was. */
const keptOf = async ({ trx }: Context, threadId: string) =>
  (await trx.selectFrom('threads').select('kept').where('id', '=', threadId).executeTakeFirst())
    ?.kept ?? undefined;

/** The first to arrive of those that hang under no other; undefined of a thread with none. */
function starterOf(all: Node[]): Node | undefined {
  const present = new Set(all.map((mail) => mail.id));
  return all.find((mail) => !mail.parentId || !present.has(mail.parentId)) ?? all[0];
}

const chatsOf = (rows: { chat_id: string | null }[]) => [
  ...new Set(rows.flatMap((row) => (row.chat_id ? [row.chat_id] : []))),
];

/** Works out again who takes part in a thread and who is new in it. */
async function summarize(context: Context, threadId: string): Promise<Node[]> {
  const { trx, isOwner } = context;
  const all = (await inThread(context, threadId)).sort(byReceipt);
  const starter = starterOf(all);
  if (!starter) {
    await trx.deleteFrom('threads').where('id', '=', threadId).execute();
    return all;
  }
  const kept = await keptOf(context, threadId);
  const members = membersOf(all, starter, kept);
  const known = await knownAmong(
    context,
    all.map((mail) => mail.from),
  );
  const marked = newcomers(all, starter, sidesOf(all), (address) => known.has(address), kept);
  for (const newcomer of [true, false]) {
    const changed = all.filter(
      (mail) => marked.has(mail.key) === newcomer && mail.newcomer !== newcomer,
    );
    if (changed.length === 0) continue;
    await trx
      .updateTable('messages')
      .set({ newcomer })
      .where(
        'id',
        'in',
        changed.map((mail) => mail.id),
      )
      .execute();
  }
  // Open: when it came, its conversation was not one a stranger started. A mail received later
  // may hang it under a stranger's, but cannot hide it from a reply that came before that one.
  const byId = new Map(all.map((mail) => [mail.id, mail]));
  const wasOpen = (mail: Node) => {
    let top = mail;
    for (let steps = 0; steps < all.length; steps++) {
      const up = byId.get(top.parentId ?? '');
      if (!up || !receivedBefore(up, mail)) break;
      top = up;
    }
    return !isStranger(top, known);
  };
  for (const open of [true, false]) {
    const stale = all.filter((mail) => wasOpen(mail) === open && mail.open !== open);
    if (stale.length === 0) continue;
    await trx
      .updateTable('messages')
      .set({ open })
      .where(
        'id',
        'in',
        stale.map((mail) => mail.id),
      )
      .execute();
    for (const mail of stale) mail.open = open;
  }
  const others = [starter.from ?? '', ...starter.recipients].filter((a) => a && !isOwner(a));
  await trx
    .updateTable('threads')
    .set({
      // With mail removed, the one at the top is not the one who began it.
      ...(!kept && {
        subject_norm: starter.topic,
        participant_key: [...new Set(others)].sort().join(','),
      }),
      members: [...members],
      last_at: (all.at(-1) as Node).receivedAt,
    })
    .where('id', '=', threadId)
    .execute();
  await assignThread(trx, context.ownerId, threadId);
  return all;
}

/** The mail and everything that hangs under it. */
function branch(thread: Map<string, Node>, root: string): Set<string> {
  const found = new Set([root]);
  for (let size = 0; size !== found.size; ) {
    size = found.size;
    for (const mail of thread.values()) {
      if (mail.parentId && found.has(mail.parentId)) found.add(mail.id);
    }
  }
  return found;
}

/**
 * Where hanging `mail` under `parent`, which hangs under it, would close a ring: the mail
 * whose link gives way. It is one that hangs under a mail received later, of several the
 * one received last; every ring has one, and which it is does not depend on any order.
 */
function weakest(thread: Map<string, Node>, mail: Node, parent: Node): Node {
  let found = receivedBefore(mail, parent) ? mail : null;
  let at = parent;
  for (let steps = 0; at.id !== mail.id && steps < thread.size; steps++) {
    const up = thread.get(at.parentId as string) as Node;
    if (receivedBefore(at, up) && (!found || receivedBefore(found, at))) found = at;
    at = up;
  }
  return found as Node;
}

/** Puts a mail where it belongs now; returns whether that is somewhere else than before. */
async function place(context: Context, mail: Node): Promise<boolean> {
  if (mail.severed) return false;
  let parent = await parentOf(context, mail);
  if ((parent?.id ?? null) === mail.parentId) return false;

  const own = new Map((await inThread(context, mail.threadId)).map((m) => [m.id, m]));
  if (parent && branch(own, mail.id).has(parent.id)) {
    const weak = weakest(own, mail, own.get(parent.id) as Node);
    if (weak.id !== mail.id) {
      await hang(context, weak, null, own);
      return place(context, (await find(context, mail.id)) as Node);
    }
    parent = null;
  }
  if ((parent?.id ?? null) === mail.parentId) return false;
  await hang(context, mail, parent, own);
  return true;
}

/**
 * Hangs a mail, with all under it, below another one or on its own. No thread grows beyond
 * its size: what would is a thread of its own, and still records what it answers.
 */
async function hang(
  context: Context,
  mail: Node,
  parent: Node | null,
  own: Map<string, Node>,
): Promise<void> {
  const { trx, ownerId } = context;
  const moving = branch(own, mail.id);
  await trx
    .updateTable('messages')
    .set({ parent_id: parent?.id ?? null })
    .where('id', '=', mail.id)
    .execute();
  const joins =
    parent &&
    (parent.threadId === mail.threadId ||
      (await inThread(context, parent.threadId)).length + moving.size <= THREAD_LIMITS.thread)
      ? parent.threadId
      : null;
  const target =
    joins ??
    (moving.size === own.size
      ? mail.threadId
      : await newThread(trx, ownerId, { topic: mail.topic, receivedAt: mail.receivedAt }));
  if (target !== mail.threadId) {
    await trx
      .updateTable('messages')
      .set({ thread_id: target })
      .where('id', 'in', [...moving])
      .execute();
    await summarize(context, mail.threadId);
  }
  await summarize(context, target);
}

type Citer = { id: string; received_at: Date };

/**
 * The mails citing this one whose place its coming can change: a citer placed under an
 * earlier mail stays where it is. Left are those with no place, those that came later, and
 * those that hang under a later claimant. Each is found from its own end, a few for each
 * sender, so that no number of citations by one costs another its turn.
 */
async function citers(context: Context, mail: Node): Promise<string[]> {
  if (mail.ids.length === 0) return [];
  const { trx, ownerId } = context;
  const ids = sql`${mail.ids}::text[]`;
  const cites = sql`(refs && ${ids} or in_reply_to && ${ids})`;

  // Materialized, so that the indexes of loose mail are what is read.
  const loose = await sql<Citer>`
    with citing as materialized (
      select id, received_at, from_key from messages
        where owner_id = ${ownerId} and parent_id is null and ${cites} and id <> ${mail.id}
    )
    select id, received_at from (
      select id, received_at,
          row_number() over (partition by from_key order by received_at) as place
        from citing
    ) as ranked
    where place <= ${THREAD_LIMITS.perSender}
    order by received_at limit ${THREAD_LIMITS.reconsidered}
  `.execute(trx);
  const rows = loose.rows;

  for (const id of mail.ids) {
    const citing = await sendersOf(context, 'message_citations', id);
    const senders = each([...citing, mail.from, ...mail.recipients]);
    const later = await sql<Citer>`
      select citer.id, citer.received_at from unnest(${senders}::text[]) as sender (key)
      cross join lateral (
        select message_id as id, received_at from message_citations
          where owner_id = ${ownerId} and cited_id = ${id} and from_key = sender.key
            and received_at >= ${mail.receivedAt} and message_id <> ${mail.id}
          order by received_at limit ${THREAD_LIMITS.perSender}
      ) as citer
    `.execute(trx);
    rows.push(...later.rows);

    const claiming = await sendersOf(context, 'messages', id);
    const claims = await claimsBy(
      context,
      id,
      mail,
      each([...claiming, mail.from, ...mail.recipients]),
      sql`received_at >= ${mail.receivedAt}`,
    );
    if (claims.length === 0) continue;
    const under = await sql<Citer>`
      with children as materialized (
        select id, received_at from messages
          where parent_id = any(${claims.map((claim) => claim.id)}::uuid[])
            and ${cites} and id <> ${mail.id}
      )
      select id, received_at from children
        order by received_at limit ${THREAD_LIMITS.reconsidered}
    `.execute(trx);
    rows.push(...under.rows);
  }
  return [...new Map(rows.map((row) => [row.id, row])).values()]
    .sort((a, b) => a.received_at.getTime() - b.received_at.getTime())
    .map((row) => row.id)
    .slice(0, THREAD_LIMITS.reconsidered);
}

/**
 * The replies without headers that may belong elsewhere now: those hanging in its thread
 * by their subject, and those received later that may join it.
 */
async function subjectReplies(context: Context, mail: Node): Promise<string[]> {
  const { trx, ownerId, owned } = context;
  const thread = await inThread(context, mail.threadId);
  const byId = new Map(thread.map((other) => [other.id, other]));
  // What was joinable when they were hung here may not be any more.
  const hung = thread
    .filter((other) => {
      const parent = other.parentId === null ? undefined : byId.get(other.parentId);
      return parent && !other.answersId && !other.cites.some((id) => parent.ids.includes(id));
    })
    .sort(byReceipt)
    .map((other) => other.id);
  // No reply joins a thread a stranger started.
  if (!thread.some((other) => other.open)) return hung;
  const { members } = await trx
    .selectFrom('threads')
    .select('members')
    .where('id', '=', mail.threadId)
    .executeTakeFirstOrThrow();
  // At most one more than a thread holds, so the spread is bounded.
  const last = new Date(
    Math.max(mail.receivedAt.getTime(), ...thread.map((m) => m.receivedAt.getTime())),
  );
  const topics = each([mail.topic, ...thread.map((m) => m.topic)])
    .filter(Boolean)
    .slice(0, THREAD_LIMITS.topics);
  if (topics.length === 0) return hung;
  const senders = each([...owned, ...members]).slice(0, THREAD_LIMITS.thread);
  // Those received at the same moment are ordered by their fingerprints.
  const { rows } = await sql<Citer & { subject: string }>`
    select reply.id, reply.subject, reply.received_at
    from unnest(${topics}::text[]) as subject_of (name)
    cross join unnest(${senders}::text[]) as sender (key)
    cross join lateral (
      select id, subject, received_at from messages
        where owner_id = ${ownerId} and topic = subject_of.name and from_key = sender.key
          and received_at >= ${mail.receivedAt}
          and received_at <= ${later(last, THREAD_LIMITS.subjectDays)}
          and id <> ${mail.id}
        order by received_at limit ${THREAD_LIMITS.perSender}
    ) as reply
    order by reply.received_at limit ${THREAD_LIMITS.reconsidered}
  `.execute(trx);
  return [...hung, ...rows.filter((row) => isReplyOrForward(row.subject)).map((row) => row.id)];
}

/**
 * The mails whose place may depend on this one.
 *
 * @param left the thread it was in before it moved
 */
async function dependents(context: Context, mail: Node, left: string): Promise<string[]> {
  // What a ring kept from hanging under a later mail is a thread's root, and may hang now.
  const roots = await mails(context)
    .where('thread_id', 'in', [left, mail.threadId])
    .where('parent_id', 'is', null)
    .where('id', '!=', mail.id)
    .limit(THREAD_LIMITS.reconsidered)
    .execute();
  return [
    ...roots.map((row) => row.id),
    ...(await citers(context, mail)),
    ...(await subjectReplies(context, mail)),
  ];
}

/**
 * What the move or arrival of `id` has unsettled in its thread. A link made by a mail
 * received later no longer holds where the owner's mail is now among what it carried off,
 * or where what stands over the later mail changed so that it is new there; and what hangs
 * nowhere, citing something that moved, may now find it fit to hang under.
 */
async function unsettled(context: Context, id: string): Promise<string[]> {
  const mail = await find(context, id);
  if (!mail) return [];
  const thread = new Map((await inThread(context, mail.threadId)).map((m) => [m.id, m]));
  const known = await knownAmong(
    context,
    [...thread.values()].map((m) => m.from),
  );
  const kept = await keptOf(context, mail.threadId);
  const broken = (one: Node) => {
    const above = thread.get(one.parentId ?? '');
    if (!above || above.own || !receivedBefore(one, above)) return false;
    const carried = [...branch(thread, one.id)].map((under) => thread.get(under) as Node);
    if (carried.some((under) => under.own && receivedBefore(under, above))) return true;
    const line = lineOf(thread, above).toReversed();
    return newcomers(line, line[0] as Node, [], (address) => known.has(address), kept).has(
      above.key,
    );
  };
  const links = [...thread.values()].filter(broken).map((one) => one.id);
  // What cites the moved mail itself is asked anyway; this is for what hangs below it.
  const below = [...branch(thread, id)].slice(1, THREAD_LIMITS.reconsidered);
  for (const under of below) links.push(...(await citers(context, thread.get(under) as Node)));
  return links;
}

/** Notes what a mail cites, to find it again from the other end. */
async function noteCitations({ trx, ownerId }: Context, mail: Node): Promise<void> {
  if (mail.cites.length === 0) return;
  await trx
    .insertInto('message_citations')
    .values(
      mail.cites.map((cited) => ({
        message_id: mail.id,
        cited_id: cited,
        owner_id: ownerId,
        from_key: mail.from ?? '',
        received_at: mail.receivedAt,
      })),
    )
    .onConflict((conflict) => conflict.columns(['message_id', 'cited_id']).doNothing())
    .execute();
}

async function contextOf(trx: Db, ownerId: string): Promise<Context> {
  const addresses = await trx
    .selectFrom('addresses')
    .select('address')
    .where('owner_id', '=', ownerId)
    .execute();
  const owned = new Set(addresses.map((row) => row.address));
  return {
    trx,
    ownerId,
    owned: [...owned],
    isOwner: (address) => owned.has(address) || owned.has(untagged(address)),
  };
}

/**
 * Removes messages of the owner for good. Who takes part in their conversations stays as it
 * is now: no mail loses its mark by it, and whoever is left at the top does not gain a place.
 */
export async function removeMail(trx: Db, ownerId: string, ids: string[]): Promise<void> {
  const context = await contextOf(trx, ownerId);
  const threads = await trx
    .selectFrom('messages')
    .select('thread_id')
    .distinct()
    .where('id', 'in', ids)
    .execute();
  for (const { thread_id } of threads) {
    const all = (await inThread(context, thread_id)).sort(byReceipt);
    const starter = starterOf(all) as Node;
    const known = await knownAmong(
      context,
      all.map((mail) => mail.from),
    );
    const kept = takingPart(
      all,
      starter,
      sidesOf(all),
      (address) => known.has(address),
      await keptOf(context, thread_id),
    );
    await trx.updateTable('threads').set({ kept }).where('id', '=', thread_id).execute();
  }
  await sql`
    insert into removed_ids (owner_id, message_id, from_key, removed_seq)
      select ${ownerId}, claimed.message_id, coalesce(m.from_key, ''),
          (select coalesce(max(seq), 0) from changes where owner_id = ${ownerId})
        from messages m cross join lateral unnest(array[m.message_id, m.wire_id]) as claimed (message_id)
        where m.id = any(${ids}::uuid[]) and claimed.message_id is not null
    on conflict do nothing
  `.execute(trx);
  await trx.updateTable('messages').set({ severed: true }).where('parent_id', 'in', ids).execute();
  const gone = await trx
    .deleteFrom('messages')
    .where('id', 'in', ids)
    .returning('chat_id')
    .execute();
  for (const { thread_id } of threads) await summarize(context, thread_id);
  await refreshChats(trx, chatsOf(gone));
}

/**
 * Takes out a mail that never left. Unlike mail removed for good it was seen by nobody: it
 * adds nobody to its conversation, and its id stays free.
 */
export async function unsendMail(trx: Db, ownerId: string, id: string): Promise<void> {
  const context = await contextOf(trx, ownerId);
  const mail = await trx
    .selectFrom('messages')
    .select('thread_id')
    .where('id', '=', id)
    .where('owner_id', '=', ownerId)
    .executeTakeFirst();
  if (!mail) return;
  await trx.updateTable('messages').set({ severed: true }).where('parent_id', '=', id).execute();
  const gone = await trx.deleteFrom('messages').where('id', '=', id).returning('chat_id').execute();
  await summarize(context, mail.thread_id);
  await refreshChats(trx, chatsOf(gone));
}

/** Places a mail just inserted in a thread of its own, and whatever it bears on. */
export async function placeMail(trx: Db, ownerId: string, messageId: string): Promise<void> {
  const context = await contextOf(trx, ownerId);
  const added = await find(context, messageId);
  if (!added) return;
  await noteCitations(context, added);
  await summarize(context, added.threadId);

  const queue = [messageId];
  for (let looked = 0; queue.length > 0 && looked <= THREAD_LIMITS.reconsidered; looked++) {
    const id = queue.shift() as string;
    const mail = await find(context, id);
    if (!mail) continue;
    const moved = await place(context, mail);
    // The new mail's arrival is followed up once, on the first look; after that only moves.
    if (!moved && looked > 0) continue;
    // What this move has unsettled is asked again before anything else.
    for (const other of await unsettled(context, id)) {
      if (!queue.includes(other)) queue.unshift(other);
    }
    const next = await find(context, id);
    for (const other of next ? await dependents(context, next, mail.threadId) : []) {
      if (!queue.includes(other)) queue.push(other);
    }
  }
}
