/**
 * Notifications are queued in the transaction that makes the message, so that none is lost
 * to a restart, and sent from the queue until the push service has taken them.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { type NotifyInput, notifyDecision } from '@jodmai/core/notify';
import { type Heading, isByHand, senderCategory } from '@jodmai/core/sender';
import { timeCritical } from '@jodmai/core/time-critical';
import { sql } from 'kysely';
import type { Db } from '../db/client.ts';
import { fault } from '../ingest/derived.ts';
import type { Log } from '../log.ts';
import { judgeMessage } from '../mail/queries.ts';
import { type Alert, type Prefs, problemPayload, pushPayload } from './payload.ts';
import type { PushSend } from './send.ts';

/** How long a notification is still worth sending; older mail is history by then. */
const LIFETIME_MS = 3 * 24 * 60 * 60_000;
const FIRST_RETRY_MS = 60_000;
const LONGEST_RETRY_MS = 60 * 60_000;
const LOOK_MS = 2_000;
const BATCH = 20;

/** What the rules need to know of a mail that has just arrived. */
async function ask(trx: Db, messageId: string) {
  const row = await trx
    .selectFrom('messages')
    .select([
      'owner_id',
      'thread_id',
      'direction',
      'imported',
      'seen',
      'received_at',
      'from_addr',
      'from_name',
      'from_key',
      'subject',
      'body_text',
      'list_id',
      'list_unsubscribe',
      'precedence',
      'auto_submitted',
    ])
    .where('id', '=', messageId)
    .executeTakeFirst();
  // His own copies are not news. History is not either, until it arrives: an imported
  // message a verified copy of which comes in is marked unread by that.
  if (!row || row.direction === 'out' || (row.imported && row.seen)) return null;
  const subscribed = await trx
    .selectFrom('push_subscriptions')
    .select('id')
    .where('owner_id', '=', row.owner_id)
    .limit(1)
    .executeTakeFirst();
  if (!subscribed) return null;

  const verdict = await judgeMessage(trx, row.owner_id, messageId);
  if (!verdict) return null;
  const person = await trx
    .selectFrom('person_addresses as a')
    .innerJoin('people as p', 'p.id', 'a.person_id')
    .select(['p.notify', 'p.blocked', 'p.category_override'])
    .where('a.owner_id', '=', row.owner_id)
    .where('a.address_key', '=', row.from_key)
    .executeTakeFirst();
  // What he chose for its conversation holds where he chose nothing for the sender.
  const conversation = await trx
    .selectFrom('messages as m')
    .innerJoin('chats as c', 'c.id', 'm.chat_id')
    .innerJoin('chat_prefs as p', (join) =>
      join.onRef('p.owner_id', '=', 'c.owner_id').onRef('p.key', '=', 'c.key'),
    )
    .select('p.notify')
    .where('m.id', '=', messageId)
    .executeTakeFirst();
  const { rows: held } = await sql<{ answered: boolean; spam: boolean }>`
    select
      exists (select 1 from messages m
        where m.thread_id = ${row.thread_id} and m.direction = 'out' and m.leaving is null
          and m.received_at <= ${row.received_at}) as answered,
      exists (select 1 from deliveries d
          where d.message_ref = ${messageId} and d.spam = 'fail')
        -- This one was filed as spam as it arrived.
        or exists (select 1 from message_labels ml join labels l on l.id = ml.label_id
          where ml.message_id = ${messageId} and l.system = 'junk')
        -- From the junk folder outwards: it is small, and senders have no index of their own.
        -- Only mail that passed the check says anything of its sender: a forgery does not.
        or exists (select 1 from labels l
          join message_labels ml on ml.label_id = l.id
          join messages m on m.id = ml.message_id
          where l.owner_id = ${row.owner_id} and l.system = 'junk'
            and m.from_key = ${row.from_key} and m.verified) as spam
  `.execute(trx);
  const { answered = false, spam = false } = held[0] ?? {};

  const heading: Heading = {
    from: row.from_addr ? { address: row.from_addr } : null,
    listId: row.list_id,
    listUnsubscribe: row.list_unsubscribe,
    precedence: row.precedence,
    autoSubmitted: row.auto_submitted,
  };
  const known = row.from_key !== null && verdict.knows(row.from_key);
  const critical = timeCritical({
    subject: row.subject,
    text: row.body_text,
    listId: row.list_id,
    listUnsubscribe: row.list_unsubscribe,
  });
  const input: NotifyInput = {
    quiet: person?.blocked ?? false,
    choice: person?.notify ?? conversation?.notify ?? null,
    inHisThread: answered,
    // His own address, checked: from himself.
    category: verdict.marks.you
      ? 'person'
      : senderCategory({
          known,
          override: person?.category_override ?? null,
          mail: heading,
          inThreadHeWrote: answered,
        }),
    imitation: verdict.imitation,
    failed: verdict.failed,
    spam: spam || row.precedence === 'junk',
    timeCritical: critical,
  };
  // A code a person he knows typed to him is ordinary mail; any other is a sign-in code.
  const signIn = critical === 'code' && !(known && isByHand(heading));
  return { ownerId: row.owner_id, input, signIn };
}

/** For a delivery that arrived at `arrived`, not one brought in by an import. */
export async function queueNotification(
  trx: Db,
  messageId: string,
  arrived: Date,
  now: Date,
): Promise<void> {
  // Days late, it is no news.
  if (now.getTime() - arrived.getTime() > LIFETIME_MS) return;
  const asked = await ask(trx, messageId);
  if (!asked) return;
  const { push, mark } = notifyDecision(asked.input);
  if (!push) return;
  await trx
    .insertInto('notifications')
    .values({
      owner_id: asked.ownerId,
      message_id: messageId,
      kind: 'mail',
      mark,
      sign_in: asked.signIn,
      queued_at: now,
      next_at: now,
      sent_at: null,
    })
    // A copy of the same message arriving again is not told twice.
    .onConflict((conflict) => conflict.columns(['message_id', 'kind']).doNothing())
    .execute();
}

/** Queued where a send fails; one that fails again is told of again. */
export async function queueProblem(
  trx: Db,
  ownerId: string,
  messageId: string,
  now: Date,
): Promise<void> {
  const fresh = { queued_at: now, next_at: now, sent_at: null };
  await trx
    .insertInto('notifications')
    .values({
      ...fresh,
      owner_id: ownerId,
      message_id: messageId,
      kind: 'send_problem',
      mark: null,
      sign_in: false,
    })
    .onConflict((conflict) =>
      conflict.columns(['message_id', 'kind']).doUpdateSet({ ...fresh, attempts: 0, served: [] }),
    )
    .execute();
}

export type NotifierDeps = { db: Db; log: Log; clock: () => Date; send: PushSend };

type Due = Awaited<ReturnType<typeof dueNotifications>>[number];

const dueNotifications = (db: Db, now: Date) =>
  db
    .selectFrom('notifications')
    .selectAll()
    .where('sent_at', 'is', null)
    .where('next_at', '<=', now)
    // New ones first: a push service that hangs must not hold them up behind its retries.
    .orderBy('attempts')
    .orderBy('next_at')
    .limit(BATCH)
    .execute();

/** What is wrong with the send of a mail now, if anything still is. */
async function problemOf(db: Db, messageId: string) {
  const send = await db
    .selectFrom('outbox')
    .select(['id', 'state'])
    .where('message_id', '=', messageId)
    .where('replaced_by', 'is', null)
    .executeTakeFirst();
  if (send?.state === 'failed' || send?.state === 'unknown') return send.state;
  if (send?.state !== 'sent') return null;
  const missed = await db
    .selectFrom('outbox_recipients')
    .select('address')
    .where('outbox_id', '=', send.id)
    .where('state', 'in', ['bounced', 'suppressed', 'failed', 'complained'])
    .limit(1)
    .executeTakeFirst();
  return missed ? 'bounced' : null;
}

/** What a queued notification says to a device, and where a press on it leads. */
async function telling(
  db: Db,
  due: Due,
): Promise<{ url: string; alert: (prefs: Prefs) => Alert } | null> {
  const mail = await db
    .selectFrom('messages')
    .select(['thread_id', 'subject', 'body_text'])
    .where('id', '=', due.message_id)
    .executeTakeFirst();
  if (!mail) return null;
  if (due.kind === 'send_problem') {
    const what = await problemOf(db, due.message_id);
    if (!what) return null;
    return {
      url: `/sent/${mail.thread_id}`,
      alert: (prefs) => problemPayload(mail.subject, what, prefs),
    };
  }
  const verdict = await judgeMessage(db, due.owner_id, due.message_id);
  if (!verdict) return null;
  const about = {
    from: verdict.from,
    you: verdict.marks.you,
    subject: mail.subject,
    text: mail.body_text,
  };
  return {
    url: `/inbox/${mail.thread_id}`,
    alert: (prefs) => pushPayload(about, { mark: due.mark, signIn: due.sign_in }, prefs),
  };
}

async function deliver({ db, log, clock, send }: NotifierDeps, due: Due): Promise<void> {
  const settle = (change: object) =>
    db.updateTable('notifications').set(change).where('id', '=', due.id).execute();
  if (clock().getTime() - due.queued_at.getTime() > LIFETIME_MS) {
    log.error('gave up on a notification the push service did not take in three days');
    await settle({ sent_at: clock() });
    return;
  }
  const devices = await db
    .selectFrom('push_subscriptions')
    .selectAll()
    .where('owner_id', '=', due.owner_id)
    // One that subscribed while its sign-in was being ended is left a row, and told nothing.
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('sessions')
            .select('sessions.id')
            .whereRef('sessions.token_hash', '=', 'push_subscriptions.session_hash')
            .where('sessions.ended_at', 'is not', null),
        ),
      ),
    )
    .execute();
  const waiting = devices.filter((device) => !due.served.includes(device.id));
  const said = await telling(db, due);
  // Gone, or no longer so: a failed mail since sent again is nothing to tell of.
  if (!said) return void (await settle({ sent_at: clock() }));

  const served = [...due.served];
  let missed = 0;
  for (const device of waiting) {
    const alert = said.alert({ preview: device.preview, showCodes: device.show_codes });
    const payload = JSON.stringify({ ...alert, url: said.url, tag: due.message_id });
    let status = 0;
    try {
      status = await send(device, payload);
    } catch (error) {
      log.error(`a push could not be sent: ${fault(error)}`);
    }
    if (status >= 200 && status < 300) served.push(device.id);
    // The browser has let the subscription go.
    else if (status === 404 || status === 410) {
      await db.deleteFrom('push_subscriptions').where('id', '=', device.id).execute();
    } else {
      if (status) log.error(`a push service answered ${status}`);
      missed++;
    }
  }
  const pause = Math.min(FIRST_RETRY_MS * 2 ** due.attempts, LONGEST_RETRY_MS);
  await settle(
    missed === 0
      ? { served, sent_at: clock() }
      : { served, attempts: due.attempts + 1, next_at: new Date(clock().getTime() + pause) },
  );
}

/** Sends what is due, once. */
export async function sendDue(deps: NotifierDeps): Promise<void> {
  for (const due of await dueNotifications(deps.db, deps.clock())) await deliver(deps, due);
}

export async function runNotifier(deps: NotifierDeps, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      await sendDue(deps);
    } catch (error) {
      deps.log.error(`sending notifications failed: ${fault(error)}`);
    }
    await sleep(LOOK_MS, undefined, { signal }).catch(() => {});
  }
}
