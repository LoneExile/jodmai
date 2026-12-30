/**
 * The spam filter: what arrives is judged once, by the words the owner has taught and a few
 * signs, and what he does with mail teaches it. It only ever files; it deletes and refuses
 * nothing. Callers hold the owner's indexing lock.
 */
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { addressKey } from '@jodmai/core/address';
import type { SpamTally } from '@jodmai/core/api';
import {
  type Counts,
  type HeaderField,
  headerFields,
  linkDomains,
  markedByItsServer,
  SPAM_AT,
  spamPoints,
  spamWords,
  wordVerdict,
} from '@jodmai/core/spam';
import type { ParsedMail } from '@jodmai/core/types';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { fault, lockOwner } from '../ingest/derived.ts';
import type { Log } from '../log.ts';
import { type Acquaintances, acquaintances, columns, judge, type Row } from './queries.ts';
import { readSettings } from './settings.ts';

type Kind = 'spam' | 'good';

/** What is kept on a mail of what the filter said of it. */
export type SpamState = {
  points?: number;
  reasons?: string[];
  marked?: boolean;
  /** Marked only because he blocked who sent it: no guess of the filter's. */
  blocked?: boolean;
  /** He has said it is not spam. */
  dismissed?: boolean;
  /** The filter could not finish; the mail stayed where it was. */
  failed?: boolean;
};

/** What the last lesson of a mail changed, for an undo. */
export type Prior = {
  kind: Kind | null;
  byOwner: boolean;
  /** The person accepted with it. */
  accepted: string | null;
  dismissed: boolean;
  /** It was moved by the same action. */
  moved: boolean;
};

export type Arrived = {
  mail: ParsedMail;
  raw: Uint8Array;
  /** What our receiving side wrote of it; null when that cannot be told from the sender's. */
  receivingChecks?: ((fields: HeaderField[]) => { score: number | null } | null) | undefined;
};

/** Judging one mail takes this long at most; past it, the mail stays where it is. */
const LIMIT_MS = 2000;
/** Lessons from old and sent mail stop here, for each kind: more would not tell more. */
const MOST_SEEDED = 3000;
/** One action teaches from this many mails at most, the latest. */
const MOST_TAUGHT = 50;
const HASH = 8;
/** The tally looks this far back. */
export const TALLY_DAYS = 28;

const hash = (word: string) => createHash('sha256').update(word).digest().subarray(0, HASH);
const packed = (words: string[]) => Buffer.concat(words.map(hash));
const unpacked = (words: Buffer) =>
  Array.from({ length: words.length / HASH }, (_, i) => words.subarray(i * HASH, (i + 1) * HASH));
const domainOf = (address: string | null) =>
  address === null ? null : addressKey(address).slice(addressKey(address).lastIndexOf('@') + 1);

async function filesOf(db: Db, messageId: string): Promise<string[]> {
  const rows = await db
    .selectFrom('attachments')
    .select('content_type')
    .where('message_id', '=', messageId)
    .execute();
  return rows.map((row) => row.content_type);
}

/** Adds one mail of a kind to each of its words, or takes it away. */
async function count(trx: Db, ownerId: string, words: Buffer, kind: Kind, by: 1 | -1) {
  const each = unpacked(words);
  if (each.length === 0) return;
  const column = sql.ref(kind);
  if (by === 1) {
    await sql`insert into spam_words (owner_id, word, ${column})
      select ${ownerId}::uuid, word, 1 from unnest(${each}::bytea[]) as word
      on conflict (owner_id, word) do update set ${column} = ${sql.ref(`spam_words.${kind}`)} + 1
    `.execute(trx);
    return;
  }
  await sql`update spam_words set ${column} = greatest(${column} - 1, 0)
    where owner_id = ${ownerId} and word = any(${each}::bytea[])`.execute(trx);
  await sql`delete from spam_words
    where owner_id = ${ownerId} and word = any(${each}::bytea[]) and spam = 0 and good = 0
  `.execute(trx);
}

async function taught(db: Db, ownerId: string): Promise<Counts> {
  const { rows } = await sql<Counts>`
    select count(*) filter (where kind = 'spam')::int as spam,
        count(*) filter (where kind = 'good')::int as good
      from spam_lessons where owner_id = ${ownerId}
  `.execute(db);
  return rows[0] ?? { spam: 0, good: 0 };
}

async function counted(db: Db, ownerId: string, words: string[]) {
  const { rows } = await sql<Counts & { word: Buffer }>`
    select word, spam, good from spam_words
      where owner_id = ${ownerId} and word = any(${words.map(hash)}::bytea[])
  `.execute(db);
  const found = new Map(rows.map((row) => [row.word.toString('hex'), row]));
  return (word: string) => found.get(hash(word).toString('hex'));
}

const keep = (db: Db, messageId: string, state: SpamState, words?: Buffer) =>
  db
    .updateTable('messages')
    .set({ spam: JSON.stringify(state), ...(words && { spam_words: words }) })
    .where('id', '=', messageId)
    .execute();

/** It passes itself off as somebody: as whose domain, when that is known. */
function posing(row: Row, owner: Acquaintances): string | boolean {
  const judged = judge(row, owner);
  return judged.imitation ? (judged.from.looksLike ?? true) : false;
}

async function decide(
  trx: Db,
  ownerId: string,
  messageId: string,
  { mail, raw, receivingChecks }: Arrived,
  file: () => Promise<unknown>,
  until: number,
): Promise<void> {
  const { spam: mode } = await readSettings(trx, ownerId);
  if (mode === 'off') return;
  const fields = headerFields(raw);
  const checks = receivingChecks?.(fields) ?? null;
  const { rows } = await sql<Row & { blocked: boolean; trusted: boolean; answered: boolean }>`
    select ${columns},
        exists (select 1 from person_addresses a join people p on p.id = a.person_id
          where a.owner_id = m.owner_id and a.address_key = m.from_key and p.blocked) as blocked,
        -- One he wrote to; or one he accepted, unless his word on their newest mail he judged is spam.
        exists (select 1 from person_addresses a join people p on p.id = a.person_id
          where a.owner_id = m.owner_id and a.address_key = m.from_key
            and (p.known or (p.accepted and coalesce((select s.kind from spam_lessons s
              join messages o on o.id = s.message_id
              where s.owner_id = m.owner_id and s.by_owner and o.from_key = m.from_key
              order by o.received_at desc limit 1), 'good') = 'good'))) as trusted,
        exists (select 1 from messages o
          where o.thread_id = m.thread_id and o.direction = 'out') as answered
      from messages m where m.id = ${messageId}
  `.execute(trx);
  const row = rows[0];
  if (!row) return;
  const words = spamWords(
    {
      subject: mail.subject,
      text: mail.text,
      sender: domainOf(row.from_addr),
      links: linkDomains(mail.html),
      files: await filesOf(trx, messageId),
    },
    until,
  );
  let state: SpamState;
  if (row.blocked) {
    state = { points: SPAM_AT, reasons: ['You blocked this sender.'], marked: true, blocked: true };
    // His own, from another address of his, is as trusted as mail he wrote to.
  } else if (row.trusted || row.answered || (row.mine && row.verified)) {
    state = { points: 0, reasons: [], marked: false };
  } else {
    const scored = spamPoints({
      words: wordVerdict(words, await counted(trx, ownerId, words), await taught(trx, ownerId)),
      checks: checks && {
        auth: {
          spf: row.spf,
          dkim: row.dkim,
          dmarc: row.dmarc,
          ...(row.spf_domain && { spfDomain: row.spf_domain }),
          dkimDomains: row.dkim_domains,
        },
        address: row.from_addr,
        score: checks.score,
      },
      poses: posing(row, await acquaintances(trx, ownerId)),
      markedByItsServer: markedByItsServer(fields),
    });
    state = { ...scored, marked: scored.points >= SPAM_AT };
  }
  if (Date.now() > until) throw new Error('the spam filter ran out of time');
  if (state.marked && !state.blocked && mode === 'file') await file();
  await keep(trx, messageId, state, packed(words));
}

/**
 * Judges a mail that has just arrived, inside its transaction but apart from it: whatever goes
 * wrong or takes too long, the mail stays where it was put, and that is noted on it.
 *
 * @param file moves it to Spam
 */
export async function judgeArrival(
  trx: Db,
  ownerId: string,
  messageId: string,
  arrived: Arrived,
  file: () => Promise<unknown>,
  log: Log,
): Promise<void> {
  await sql`savepoint spam`.execute(trx);
  try {
    const { rows } = await sql<{ was: string }>`
      select current_setting('statement_timeout') as was
    `.execute(trx);
    await sql`select set_config('statement_timeout', ${String(LIMIT_MS)}, true)`.execute(trx);
    await decide(trx, ownerId, messageId, arrived, file, Date.now() + LIMIT_MS);
    await sql`select set_config('statement_timeout', ${rows[0]?.was ?? '0'}, true)`.execute(trx);
    await sql`release savepoint spam`.execute(trx);
  } catch (error) {
    await sql`rollback to savepoint spam`.execute(trx);
    log.error(`the spam filter failed on message ${messageId}: ${fault(error)}`);
    await keep(trx, messageId, { failed: true });
  }
}

const lessonOf = (trx: Db, messageId: string) =>
  trx.selectFrom('spam_lessons').selectAll().where('message_id', '=', messageId).executeTakeFirst();

/** Its words as they were when it arrived, else made from what is kept of it. */
async function wordsOf(trx: Db, messageId: string) {
  const row = await trx
    .selectFrom('messages')
    .select(['subject', 'body_text', 'from_addr', 'from_key', 'spam', 'spam_words'])
    .where('id', '=', messageId)
    .executeTakeFirstOrThrow();
  const words =
    row.spam_words ??
    packed(
      spamWords({
        subject: row.subject,
        text: row.body_text,
        sender: domainOf(row.from_addr),
        files: await filesOf(trx, messageId),
      }),
    );
  return { ...row, words };
}

/** Writes a lesson of one mail, counting its words once. */
async function learn(
  trx: Db,
  ownerId: string,
  messageId: string,
  {
    kind,
    byOwner,
    words,
    prior,
  }: { kind: Kind; byOwner: boolean; words: Buffer; prior: Prior | null },
) {
  const had = await lessonOf(trx, messageId);
  if (had && had.kind !== kind) await count(trx, ownerId, had.words, had.kind, -1);
  if (had?.kind !== kind) await count(trx, ownerId, had?.words ?? words, kind, 1);
  const lesson = { kind, by_owner: byOwner, prior: prior && JSON.stringify(prior) };
  await trx
    .insertInto('spam_lessons')
    .values({ message_id: messageId, owner_id: ownerId, words, ...lesson })
    .onConflict((conflict) => conflict.column('message_id').doUpdateSet(lesson))
    .execute();
}

/**
 * The owner said what these are: learns from each, and accepts the sender of what is not spam,
 * so that it cannot happen again.
 *
 * @param moved those the same action moved
 * @returns those whose mark it took away
 */
export async function teach(
  trx: Db,
  ownerId: string,
  messageIds: string[],
  kind: Kind,
  moved: Set<string>,
): Promise<string[]> {
  const unmarked: string[] = [];
  for (const id of messageIds.slice(-MOST_TAUGHT)) {
    const message = await wordsOf(trx, id);
    const had = await lessonOf(trx, id);
    let accepted: string | null = null;
    let dismissed = false;
    if (kind === 'good') {
      const person = await trx
        .updateTable('people')
        .set({ accepted: true })
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('person_addresses')
            .select('person_id')
            .where('owner_id', '=', ownerId)
            .where('address_key', '=', message.from_key ?? ''),
        )
        .where('accepted', '=', false)
        // Not spam says nothing about a block: that is lifted by its own button.
        .where('blocked', '=', false)
        .returning('id')
        .executeTakeFirst();
      accepted = person?.id ?? null;
      dismissed = message.spam?.marked === true && message.spam.dismissed !== true;
      if (dismissed) {
        await keep(trx, id, { ...message.spam, dismissed: true });
        unmarked.push(id);
      }
    }
    // Said again with nothing to change: what an undo would take back stays as it was.
    if (had?.kind === kind && accepted === null && !dismissed && !moved.has(id)) continue;
    await learn(trx, ownerId, id, {
      kind,
      byOwner: true,
      words: message.words,
      prior: {
        kind: had?.kind ?? null,
        byOwner: had?.by_owner ?? false,
        accepted,
        dismissed,
        moved: moved.has(id),
      },
    });
  }
  return unmarked;
}

/**
 * Takes back what the last action on these mails taught.
 *
 * @param said what the undone action taught; a mail that has been told otherwise since keeps that
 * @returns those the action had not moved, which an undo must not move either, and those whose
 * mark is back
 */
export async function unteach(trx: Db, ownerId: string, messageIds: string[], said: Kind) {
  const stayed = new Set<string>();
  const marked: string[] = [];
  for (const id of messageIds.slice(-MOST_TAUGHT)) {
    const had = await lessonOf(trx, id);
    if (!had?.prior || had.kind !== said) continue;
    const { prior } = had;
    if (!prior.moved) stayed.add(id);
    if (prior.accepted) {
      await trx
        .updateTable('people')
        .set({ accepted: false })
        .where('id', '=', prior.accepted)
        .where('owner_id', '=', ownerId)
        .execute();
    }
    if (prior.dismissed) {
      await sql`update messages set spam = spam - 'dismissed' where id = ${id}`.execute(trx);
      marked.push(id);
    }
    if (prior.kind === null) {
      await count(trx, ownerId, had.words, had.kind, -1);
      await trx.deleteFrom('spam_lessons').where('message_id', '=', id).execute();
    } else {
      await learn(trx, ownerId, id, {
        kind: prior.kind,
        byOwner: prior.byOwner,
        words: had.words,
        prior: null,
      });
    }
  }
  return { stayed, marked };
}

/**
 * Learns once from mail that says what it is without being asked: what the owner sent and what
 * he kept is good, and old mail imported into Spam is spam. A batch at a time.
 *
 * @returns how many it learned from
 */
export async function seedLessons(db: Db, ownerId: string, most = 100): Promise<number> {
  const had = await sql<Counts>`
    select count(*) filter (where kind = 'spam')::int as spam,
        count(*) filter (where kind = 'good')::int as good
      from spam_lessons where owner_id = ${ownerId} and not by_owner
  `.execute(db);
  const seeded = had.rows[0] ?? { spam: 0, good: 0 };
  const { rows } = await sql<{ id: string; kind: Kind }>`
    with mail as (
      select m.id, m.direction, m.imported, m.seen, m.spam,
          coalesce(bool_or(l.system = 'junk'), false) as junk,
          coalesce(bool_or(l.system = 'trash'), false) as binned,
          coalesce(bool_or(l.system = 'inbox'), false) as inbox
        from messages m
        left join message_labels ml on ml.message_id = m.id
        left join labels l on l.id = ml.label_id
        where m.owner_id = ${ownerId} and m.derived = 'done'
          and not exists (select 1 from spam_lessons s where s.message_id = m.id)
        group by m.id
    )
    select id, case when junk then 'spam' else 'good' end as kind from mail
      where not binned and (
        (junk and imported and ${seeded.spam < MOST_SEEDED})
        or (not junk and ${seeded.good < MOST_SEEDED} and (
          direction = 'out' or imported
          or (seen and not inbox and coalesce((spam->>'marked')::boolean, false) = false)
        ))
      )
      limit ${most}
  `.execute(db);
  if (rows.length === 0) return 0;
  await db.transaction().execute(async (trx) => {
    await lockOwner(trx, ownerId);
    for (const { id, kind } of rows) {
      if (await lessonOf(trx, id)) continue;
      const { words } = await wordsOf(trx, id);
      await learn(trx, ownerId, id, { kind, byOwner: false, words, prior: null });
    }
  });
  return rows.length;
}

/** How long the seeding rests once it has nothing left. */
const SEED_PAUSE_MS = 10 * 60_000;

/** Seeds the lessons batch by batch, resting between rounds, until told to stop. */
export async function runSeeding(
  { db, log }: { db: Db; log: Log },
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const users = await db.selectFrom('users').select('id').execute();
      for (const { id } of users) {
        while (!signal.aborted && (await seedLessons(db, id)) > 0);
      }
    } catch (error) {
      log.error(`learning from kept mail failed: ${fault(error)}`);
    }
    await sleep(SEED_PAUSE_MS, undefined, { signal }).catch(() => {});
  }
}

/** What the filter has said of arriving mail, and what the owner made of it. */
export async function spamTally(db: Db, ownerId: string, now: Date): Promise<SpamTally> {
  const since = new Date(now.getTime() - TALLY_DAYS * 86_400_000);
  const { rows } = await sql<Omit<SpamTally, 'days'>>`
    with mail as (
      select coalesce((m.spam->>'marked')::boolean, false) as marked, s.kind, m.seen,
          exists (select 1 from message_labels ml join labels l on l.id = ml.label_id
            where ml.message_id = m.id and l.system in ('junk', 'trash')) as away
        from messages m
        left join spam_lessons s on s.message_id = m.id and s.by_owner
        where m.owner_id = ${ownerId} and m.received_at >= ${since}
          and jsonb_exists(m.spam, 'points') and not jsonb_exists(m.spam, 'blocked')
    )
    select count(*)::int as looked,
        count(*) filter (where marked)::int as marked,
        count(*) filter (where marked and kind = 'spam')::int as agreed,
        count(*) filter (where marked and kind = 'good')::int as disagreed,
        count(*) filter (where marked and kind is null and seen and not away)::int as kept,
        count(*) filter (where not marked and kind = 'spam')::int as missed
      from mail
  `.execute(db);
  const counts = rows[0] ?? { looked: 0, marked: 0, agreed: 0, disagreed: 0, kept: 0, missed: 0 };
  return { days: TALLY_DAYS, ...counts };
}
