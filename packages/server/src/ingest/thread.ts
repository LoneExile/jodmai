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
  isNewcomer,
  membersOf,
  receivedBefore,
  THREAD_LIMITS,
  type ThreadMail,
} from '@jodmai/core/thread';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';

type Node = ThreadMail & {
  id: string;
  threadId: string;
  parentId: string | null;
  answersId: string | null;
  subject: string;
  topic: string;
  newcomer: boolean;
};

type Context = { trx: Db; ownerId: string; isOwner: (address: string) => boolean };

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
] as const;

const DAY = 86_400_000;
const later = (date: Date, days: number) => new Date(date.getTime() + days * DAY);

const mails = ({ trx, ownerId }: Context) =>
  trx.selectFrom('messages').select(COLUMNS).where('owner_id', '=', ownerId);

type Row = Awaited<ReturnType<ReturnType<typeof mails>['execute']>>[number];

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

/** The mails claiming an id, received before `mail` or after it, earliest first. */
async function claimants(
  context: Context,
  id: string,
  mail: Node,
  side: 'before' | 'after',
): Promise<Node[]> {
  // Two queries, so that each can stop at its limit along an index.
  const claiming = (column: 'message_id' | 'wire_id') => {
    const query = mails(context)
      .where(column, '=', id)
      .where('id', '!=', mail.id)
      .where('received_at', side === 'before' ? '<=' : '>=', mail.receivedAt)
      .orderBy('received_at')
      .orderBy('fingerprint')
      .limit(THREAD_LIMITS.claimants);
    if (side === 'before') return query;
    // Only a mail this one was written to, or for the owner's mail another of the owner's,
    // can take it later: ask for no others.
    return query.where((eb) =>
      eb.or([
        eb('from_key', 'in', ['', ...mail.recipients]),
        ...(mail.own ? [eb('direction', '=', 'out')] : []),
      ]),
    );
  };
  const rows = [
    ...(await claiming('message_id').execute()),
    ...(await claiming('wire_id').execute()),
  ];
  const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
  return (await nodes(context, unique))
    .filter((other) => receivedBefore(other, mail) === (side === 'before'))
    .sort(byReceipt)
    .slice(0, THREAD_LIMITS.claimants);
}

/**
 * For a reply that names no mail we hold: the latest mail of its subject, in the 30 days
 * before it, in a thread where its sender (of the owner's mail: a recipient) took part.
 */
async function bySubject(context: Context, mail: Node): Promise<Node | null> {
  if (mail.failed || !mail.topic || !isReplyOrForward(mail.subject)) return null;
  const others = mail.own ? mail.recipients : mail.from === null ? [] : [mail.from];
  if (others.length === 0) return null;
  const rows = await mails(context)
    .where('topic', '=', mail.topic)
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
  // Keyed by starter: what is one thread now may have been two when the reply came.
  const refused = new Set<string>();
  for (const candidate of candidates) {
    if (refused.size === THREAD_LIMITS.subjectThreads) break;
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
    if (refused.has(starter.id)) continue;
    const members = membersOf(
      [...earlier.values()].filter((other) => top(other).id === starter.id),
      starter,
    );
    if (others.some((address) => members.has(address))) return candidate;
    refused.add(starter.id);
  }
  return null;
}

async function parentOf(context: Context, mail: Node): Promise<Node | null> {
  // The owner's own reply knows what it answers and needs no header.
  if (mail.answersId) return (await find(context, mail.answersId)) ?? null;
  const cites = mail.cites.slice(0, THREAD_LIMITS.cites);
  for (const id of cites) {
    const chosen = answeredAmong(mail, await claimants(context, id, mail, 'before'));
    if (chosen === 'ambiguous') return null;
    if (chosen) return chosen;
  }
  const subject = await bySubject(context, mail);
  if (subject) return subject;
  // Nothing it could hang under was here when it came: the first to arrive after that is.
  let first: Node | null = null;
  for (const id of cites) {
    const claimant = (await claimants(context, id, mail, 'after')).find((c) => adopts(c, mail));
    if (claimant && (!first || receivedBefore(claimant, first))) first = claimant;
  }
  return first;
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

/** Works out again who takes part in a thread and who is new in it. */
async function summarize(context: Context, threadId: string): Promise<Node[]> {
  const { trx, isOwner } = context;
  const all = (await inThread(context, threadId)).sort(byReceipt);
  const present = new Set(all.map((mail) => mail.id));
  const starter = all.find((mail) => !mail.parentId || !present.has(mail.parentId)) ?? all[0];
  if (!starter) {
    await trx.deleteFrom('threads').where('id', '=', threadId).execute();
    return all;
  }
  const members = membersOf(all, starter);
  for (const newcomer of [true, false]) {
    const changed = all.filter(
      (mail) => isNewcomer(mail, starter, members) === newcomer && mail.newcomer !== newcomer,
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
  const others = [starter.from ?? '', ...starter.recipients].filter((a) => a && !isOwner(a));
  await trx
    .updateTable('threads')
    .set({
      subject_norm: starter.topic,
      participant_key: [...new Set(others)].sort().join(','),
      members: [...members],
      last_at: (all.at(-1) as Node).receivedAt,
    })
    .where('id', '=', threadId)
    .execute();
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

/**
 * The mails citing this one whose place its coming can change: a citer placed under an
 * earlier mail stays where it is. Left are those with no place, those that came later, and
 * those that hang under a later claimant. Three queries, so that each follows an index
 * and none reads through all who cite a much cited id.
 */
async function citers(context: Context, mail: Node): Promise<string[]> {
  if (mail.ids.length === 0) return [];
  const { trx, ownerId } = context;
  const ids = sql`${mail.ids}::text[]`;
  const cites = sql<boolean>`(messages.refs && ${ids} or messages.in_reply_to && ${ids})`;
  const citing = () =>
    trx
      .selectFrom('messages')
      .select(['messages.id', 'messages.received_at'])
      .where('messages.owner_id', '=', ownerId)
      .where('messages.id', '!=', mail.id)
      .where(cites)
      .orderBy('messages.received_at')
      .limit(THREAD_LIMITS.reconsidered);
  const rows = [
    ...(await citing().where('messages.parent_id', 'is', null).execute()),
    ...(await citing().where('messages.received_at', '>=', mail.receivedAt).execute()),
    ...(await citing()
      .innerJoin('messages as parent', 'parent.id', 'messages.parent_id')
      .where('parent.owner_id', '=', ownerId)
      .where('parent.received_at', '>=', mail.receivedAt)
      .execute()),
  ];
  return [...new Map(rows.map((row) => [row.id, row])).values()]
    .sort((a, b) => a.received_at.getTime() - b.received_at.getTime())
    .map((row) => row.id)
    .slice(0, THREAD_LIMITS.reconsidered);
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
  const found = [...roots.map((row) => row.id), ...(await citers(context, mail))];
  // Replies that came later may join its thread by their subject.
  const thread = await inThread(context, mail.threadId);
  // At most one more than a thread holds, so the spread is bounded.
  const last = new Date(
    Math.max(mail.receivedAt.getTime(), ...thread.map((m) => m.receivedAt.getTime())),
  );
  const replies = await mails(context)
    .where('topic', 'in', [...new Set(thread.map((m) => m.topic).filter(Boolean)), mail.topic])
    .where('topic', '!=', '')
    .where('id', '!=', mail.id)
    // Those received at the same moment are ordered by their fingerprints.
    .where('received_at', '>=', mail.receivedAt)
    .where('received_at', '<=', later(last, THREAD_LIMITS.subjectDays))
    .orderBy('received_at')
    .limit(THREAD_LIMITS.reconsidered)
    .execute();
  found.push(...replies.filter((row) => isReplyOrForward(row.subject)).map((row) => row.id));
  return found;
}

/** Places a mail just inserted in a thread of its own, and whatever it bears on. */
export async function placeMail(trx: Db, ownerId: string, messageId: string): Promise<void> {
  const addresses = await trx
    .selectFrom('addresses')
    .select('address')
    .where('owner_id', '=', ownerId)
    .execute();
  const owned = new Set(addresses.map((row) => row.address));
  const context: Context = {
    trx,
    ownerId,
    isOwner: (address) => owned.has(address) || owned.has(untagged(address)),
  };
  const added = await find(context, messageId);
  if (!added) return;
  await summarize(context, added.threadId);

  const queue = [messageId];
  for (let looked = 0; queue.length > 0 && looked <= THREAD_LIMITS.reconsidered; looked++) {
    const id = queue.shift() as string;
    const mail = await find(context, id);
    if (!mail) continue;
    const moved = await place(context, mail);
    if (!moved && id !== messageId) continue;
    const next = await find(context, id);
    for (const other of next ? await dependents(context, next, mail.threadId) : []) {
      if (!queue.includes(other)) queue.push(other);
    }
  }
}
