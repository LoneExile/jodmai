/**
 * Fetches arrived mail. Every half minute, or at once when poked, it takes what waits at the
 * provider into the mailbox; a message is acknowledged only once it is safely here.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { cloudflareInbound } from '@jodmai/providers/cloudflare/inbound';
import { s3Client, s3ObjectStore } from '@jodmai/providers/object-store';
import type { InboundSource } from '@jodmai/providers/types';
import { resync } from '../cli/resync.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';
import { type AcceptDeps, acceptInbound } from './accept.ts';
import { fault } from './derived.ts';

export type PullerDeps = AcceptDeps & { source: InboundSource; log: Log; status: PullStatus };

const PAUSE_MS = 30_000;
/** Between tries at bringing back what a try before could not. */
const RETRY_MS = 10 * 60_000;
/** More than waits at once; what cannot be taken stays listed and must not crowd out the rest. */
const MOST = 1000;

/** What the puller has to say for itself, and the way to have it look now. */
export function createPullStatus(clock: () => Date) {
  let wake = new AbortController();
  return {
    /** When the provider last answered; null before it first did. */
    lastPullAt: null as Date | null,
    /** From when a pull is owed: the start, or the moment there was somebody to take mail. */
    since: clock(),
    /** When the oldest message that could not be taken arrived; null when none waits. */
    oldestPending: null as Date | null,
    workerVersion: null as string | null,
    clock,
    /** Looks now rather than at the next turn; during a look, once more after it. */
    poke() {
      wake.abort();
    },
    /** Waits out the pause, unless poked or stopped. */
    async pause(ms: number, signal: AbortSignal): Promise<void> {
      await sleep(ms, undefined, { signal: AbortSignal.any([signal, wake.signal]) }).catch(
        () => {},
      );
      wake = new AbortController();
    },
  };
}

export type PullStatus = ReturnType<typeof createPullStatus>;

export const openMailSource = (mail: NonNullable<Config['mail']>): InboundSource =>
  cloudflareInbound(s3ObjectStore(s3Client(mail), mail.bucket));

export const ownerOf = async (db: Db) =>
  (await db.selectFrom('users').select('id').where('role', '=', 'owner').executeTakeFirst())?.id;

/** One look: takes in what waits, and acknowledges what is safely here. */
export async function pullOnce(deps: PullerDeps, ownerId: string, signal: AbortSignal) {
  const { source, status, log } = deps;
  const waiting = await source.pull(MOST);
  status.lastPullAt = status.clock();
  let oldest: Date | null = null;
  for (const message of waiting) {
    if (signal.aborted) return;
    try {
      await acceptInbound(deps, ownerId, message);
      await source.ack(message);
      status.workerVersion = message.workerVersion ?? status.workerVersion;
    } catch (error) {
      // It stays where it is and is tried again; the rest are not held up.
      log.error(`taking in ${message.key} failed: ${fault(error)}`);
      if (!oldest || message.receivedAt < oldest) oldest = message.receivedAt;
    }
  }
  status.oldestPending = oldest;
}

async function keepPulling(deps: PullerDeps, signal: AbortSignal, pauseMs: number) {
  while (!signal.aborted) {
    try {
      const owner = await ownerOf(deps.db);
      // With nobody to take it, mail waits at the provider and no look is owed.
      if (!owner) deps.status.since = deps.status.clock();
      else await pullOnce(deps, owner, signal);
    } catch (error) {
      deps.log.error(`fetching mail failed: ${fault(error)}`);
    }
    await deps.status.pause(pauseMs, signal);
  }
}

/** Goes over what was taken before until all of it is here; the copies do not last. */
async function bringBack(deps: PullerDeps, signal: AbortSignal, waitMs: number, retryMs: number) {
  while (!signal.aborted) {
    let again = waitMs;
    try {
      const owner = await ownerOf(deps.db);
      if (owner) {
        if ((await resync(deps, owner, signal)).failed === 0) return;
        again = retryMs;
      }
    } catch (error) {
      deps.log.error(`bringing mail back failed: ${fault(error)}`);
      again = retryMs;
    }
    await sleep(again, undefined, { signal }).catch(() => {});
  }
}

/**
 * Runs until the signal: looks for arrived mail, and beside that, so that new mail does not
 * wait for it, brings back what this mailbox lacks of the mail taken before.
 */
export async function runPuller(
  deps: PullerDeps,
  signal: AbortSignal,
  pauseMs = PAUSE_MS,
  retryMs = RETRY_MS,
) {
  await Promise.all([
    keepPulling(deps, signal, pauseMs),
    bringBack(deps, signal, pauseMs, retryMs),
  ]);
}
