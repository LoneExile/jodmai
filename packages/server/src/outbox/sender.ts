/**
 * Takes what is due and hands it to the provider, once. A send is marked as taken before
 * anything is done, and in the bucket before the provider hears of it: whatever stops in
 * between, it is never sent a second time by itself.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { OutboundSender, SendResult } from '@jodmai/providers/types';
import { sql } from 'kysely';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import { fault } from '../ingest/derived.ts';
import type { Log } from '../log.ts';
import { queueProblem } from '../push/queue.ts';
import type { Marker, SendMarkers } from './markers.ts';
import { stripBcc } from './mime.ts';
import { held, moved, notSent, type Send, sent, takeBack } from './settle.ts';

export type SenderDeps = {
  db: Db;
  blobs: BlobStore;
  outbound: OutboundSender;
  markers: SendMarkers;
  log: Log;
  clock: () => Date;
  /** Recipients in any 24 hours, past which nothing more goes. */
  dailyLimit: number;
};

const DAY_MS = 24 * 60 * 60_000;
/** The bucket drops the note of a send after 90 days: past that, nothing says whether it went. */
const NOTE_KEPT_MS = 89 * DAY_MS;
const FIRST_RETRY_MS = 30_000;
const LONGEST_RETRY_MS = 60 * 60_000;
const IDLE_MS = 1_000;
const BROKEN_MS = 5_000;

const UNREACHABLE = 'the mail bucket cannot be reached';
const STOPPED = 'the server stopped while sending; the mail may have gone';
const NOTED = 'an earlier try of this mail is noted in the mail bucket; it may have gone then';
const TOO_OLD = 'it waited so long that nothing can tell any more whether it went';

type Taken = Send & { recipients: string[] };

/** Takes one send that is due, or settles one that is not to go. False when none is due. */
async function claim({ db, clock, dailyLimit }: SenderDeps): Promise<Taken | boolean> {
  const now = clock();
  const due = await db
    .selectFrom('outbox')
    .select(['id', 'owner_id'])
    .where('state', '=', 'queued')
    .where('next_at', '<=', now)
    .orderBy('next_at')
    .limit(1)
    .executeTakeFirst();
  if (!due) return false;
  return db.transaction().execute(async (trx) => {
    const send = await held(trx, due.owner_id, due.id);
    // Undone, or taken by another, in the meantime.
    if (send?.state !== 'queued' || send.next_at > now) return false;
    // Its mail was deleted for good while the provider was being asked: it is not tried again.
    if (!send.message_id) {
      await takeBack(trx, send, 'cancel', now);
      return true;
    }
    const recipients = (
      await trx
        .selectFrom('outbox_recipients')
        .select('address')
        .where('outbox_id', '=', send.id)
        .orderBy(sql`ctid`)
        .execute()
    ).map((row) => row.address);
    const { count } = await trx
      .selectFrom('outbox_recipients as r')
      .innerJoin('outbox as o', 'o.id', 'r.outbox_id')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('o.claimed_at', '>', new Date(now.getTime() - DAY_MS))
      .where('o.state', 'in', ['sending', 'sent', 'unknown'])
      .executeTakeFirstOrThrow();
    if (Number(count) + recipients.length > dailyLimit) {
      const reason = 'more recipients in a day than this server allows';
      await notSent(trx, send, 'give_up', now, { code: 'daily_limit', reason });
      return true;
    }
    const taken = {
      state: moved(send.state, 'claim'),
      attempts: send.attempts + 1,
      claimed_at: now,
      first_tried_at: send.first_tried_at ?? now,
    };
    await trx.updateTable('outbox').set(taken).where('id', '=', send.id).execute();
    return { ...send, ...taken, recipients };
  });
}

/** Back to wait, unless it has waited a day. */
async function later(
  trx: Db,
  send: Send,
  now: Date,
  why: { reason: string; afterMs?: number },
): Promise<void> {
  if (send.first_tried_at && now.getTime() - send.first_tried_at.getTime() >= DAY_MS) {
    return notSent(trx, send, 'give_up', now, { code: 'gave_up', reason: why.reason });
  }
  const backoff = Math.min(FIRST_RETRY_MS * 2 ** (send.attempts - 1), LONGEST_RETRY_MS);
  await trx
    .updateTable('outbox')
    .set({
      state: moved(send.state, 'retry'),
      // Asked to wait longer than that, it asks again: a mail is not parked out of sight.
      next_at: new Date(
        now.getTime() + Math.min(Math.max(backoff, why.afterMs ?? 0), LONGEST_RETRY_MS),
      ),
      reason: why.reason.slice(0, 500),
    })
    .where('id', '=', send.id)
    .execute();
}

type Outcome = SendResult | { kind: 'withdrawn' };

async function apply(trx: Db, send: Send, outcome: Outcome, now: Date): Promise<void> {
  const each = (state: 'failed') =>
    trx.updateTable('outbox_recipients').set({ state }).where('outbox_id', '=', send.id).execute();
  switch (outcome.kind) {
    case 'accepted': {
      for (const { address, state } of outcome.recipients) {
        await trx
          .updateTable('outbox_recipients')
          .set({ state })
          .where('outbox_id', '=', send.id)
          .where('address', '=', address)
          .execute();
      }
      const missed = outcome.recipients.filter(
        (one) => one.state === 'bounced' || one.state === 'suppressed',
      );
      // Nobody has it: it failed, and its draft stays open to be put right.
      if (missed.length > 0 && missed.length === outcome.recipients.length) {
        const reason = 'no recipient could be reached';
        return notSent(trx, send, 'refuse', now, { code: 'unreached', reason });
      }
      await sent(trx, send, 'accept', now, outcome.providerMessageId);
      if (missed.length > 0 && send.message_id) {
        await queueProblem(trx, send.owner_id, send.message_id, now);
      }
      return;
    }
    case 'refused':
      await each('failed');
      return notSent(trx, send, 'refuse', now, outcome);
    case 'retry':
      return later(trx, send, now, outcome);
    case 'unknown':
      return notSent(trx, send, 'lose', now, outcome);
    case 'withdrawn':
      return takeBack(trx, send, 'withdraw', now);
  }
}

/**
 * Writes down what became of a taken send. Only this process knows it, so it goes on trying
 * while the database is away; a send left as taken is told of as unknown at the next start.
 */
async function settle(
  { db, log, clock }: SenderDeps,
  { owner_id: ownerId, id }: Send,
  outcome: Outcome,
  signal?: AbortSignal,
): Promise<void> {
  for (;;) {
    try {
      await db.transaction().execute(async (trx) => {
        const send = await held(trx, ownerId, id);
        if (send?.state === 'sending') await apply(trx, send, outcome, clock());
        // Another start of the server called it unknown meanwhile: the answer still stands.
        else if (send?.state === 'unknown' && outcome.kind === 'accepted') {
          await sent(trx, send, 'confirm', clock(), outcome.providerMessageId);
        }
      });
      return;
    } catch (error) {
      log.error(`what became of a send could not be written down: ${fault(error)}`);
      if (!signal || signal.aborted) throw error;
      await sleep(BROKEN_MS, undefined, { signal }).catch(() => {});
    }
  }
}

async function attempt(deps: SenderDeps, send: Taken, signal?: AbortSignal): Promise<void> {
  const { blobs, outbound, markers, log, clock } = deps;
  const finish = (outcome: Outcome) => settle(deps, send, outcome, signal);
  // Takes back the note where the provider was not asked: left behind, the next try would
  // take it for that of an earlier send.
  const unnote = () =>
    markers.remove(send.id).catch((error) => {
      log.error(`the note of a send could not be taken back: ${fault(error)}`);
    });
  let marker: Marker | null;
  let mime: Uint8Array;
  let writing = false;
  try {
    marker = await markers.read(send.id);
    if (marker === 'cancelled') return finish({ kind: 'withdrawn' });
    if (marker) return finish({ kind: 'unknown', reason: NOTED });
    if (clock().getTime() - send.send_after.getTime() >= NOTE_KEPT_MS) {
      return finish({ kind: 'unknown', reason: TOO_OLD });
    }
    // A day of tries is up. A database put back from a backup may still hold as waiting what
    // was given up since, and he may have sent something else in its place.
    if (send.first_tried_at && clock().getTime() - send.first_tried_at.getTime() >= DAY_MS) {
      return finish({ kind: 'retry', reason: send.reason ?? UNREACHABLE });
    }
    mime = stripBcc(await blobs.get(send.blob));
    writing = true;
    await markers.write(send.id, 'sending', clock());
  } catch (error) {
    log.error(`a mail waits: ${fault(error)}`);
    // The note may stand though writing it was answered with an error.
    if (writing) await unnote();
    return finish({ kind: 'retry', reason: UNREACHABLE });
  }
  let outcome: SendResult;
  try {
    outcome = await outbound.send({ from: send.from_address, recipients: send.recipients, mime });
  } catch (error) {
    log.error(`sending failed without an answer: ${fault(error)}`);
    outcome = { kind: 'unknown', reason: 'the connection failed while the mail was being sent' };
  }
  // Provably not sent.
  if (outcome.kind === 'retry') await unnote();
  await finish(outcome);
}

/** Does one thing that is due. False when nothing is. */
export async function sendNext(deps: SenderDeps, signal?: AbortSignal): Promise<boolean> {
  const taken = await claim(deps);
  if (typeof taken === 'boolean') return taken;
  await attempt(deps, taken, signal);
  return true;
}

/** At start, before anything is sent: what was being sent when the server stopped is unknown. */
export async function recoverSending({
  db,
  clock,
}: Pick<SenderDeps, 'db' | 'clock'>): Promise<number> {
  const stuck = await db
    .selectFrom('outbox')
    .select(['id', 'owner_id'])
    .where('state', '=', 'sending')
    .execute();
  for (const { id, owner_id: ownerId } of stuck) {
    await db.transaction().execute(async (trx) => {
      const send = await held(trx, ownerId, id);
      if (send?.state === 'sending') {
        await notSent(trx, send, 'lose', clock(), { reason: STOPPED });
      }
    });
  }
  return stuck.length;
}

export async function runSender(deps: SenderDeps, signal: AbortSignal): Promise<void> {
  let recovered = false;
  while (!signal.aborted) {
    let wait = IDLE_MS;
    try {
      if (!recovered) {
        await recoverSending(deps);
        recovered = true;
      }
      if (await sendNext(deps, signal)) continue;
    } catch (error) {
      deps.log.error(`sending failed: ${fault(error)}`);
      wait = BROKEN_MS;
    }
    await sleep(wait, undefined, { signal }).catch(() => {});
  }
}
