/**
 * `GET /healthz`, for a monitor and the container's own check; it needs no sign-in and so
 * says nothing of any mail but counts. 503 when the database is away, or when arriving mail
 * has not been fetched for ten minutes.
 */
import { WORKER_VERSION } from '@jodmai/providers/cloudflare/wire';
import type { Context } from 'hono';
import { sql } from 'kysely';
import serverPackage from '../../../package.json' with { type: 'json' };
import type { Deps } from '../../deps.ts';
import type { PullStatus } from '../../ingest/puller.ts';

const OVERDUE_MS = 10 * 60_000;

/** The same answer under `/api/health`, for a signed-in page. */
export const health = (deps: Deps) => async (c: Context) => {
  const { version } = serverPackage;
  try {
    // Mail taken in that is not yet fully in the mailbox: not listed, or not done.
    const { rows } = await sql<{ waiting: number; due: Date | null }>`
      select (select count(*) from deliveries where state <> 'indexed')
           + (select count(*) from messages m where m.derived <> 'done' and not exists (
                select 1 from deliveries d where d.message_ref = m.id and d.state <> 'indexed'))
           as waiting,
             (select min(send_after) from outbox
               where state in ('queued', 'sending') and replaced_by is null) as due
    `.execute(deps.db);
    const waiting = Number(rows[0]?.waiting);
    // How long the longest waiting send has been due. A retry may wait for hours, so this
    // warns and does not fail the check.
    const due = rows[0]?.due;
    const late = due ? deps.clock().getTime() - due.getTime() : 0;
    const outboxSeconds = late > 0 ? Math.round(late / 1000) : null;
    const fetching = deps.pull ? await report(deps, deps.pull) : { ok: true, warnings: [] };
    const failed = await sql<{ failed: boolean }>`
      select exists (select 1 from messages
        where received_at > ${new Date(deps.clock().getTime() - 86_400_000)}
          and spam ->> 'failed' = 'true') as failed
    `.execute(deps.db);
    const warnings = [
      ...fetching.warnings,
      ...(late > OVERDUE_MS ? ['mail is waiting to be sent'] : []),
      ...(failed.rows[0]?.failed ? ['the spam filter did not finish on some mail of today'] : []),
    ];
    return c.json(
      { ...fetching, version, waiting, outboxSeconds, warnings },
      fetching.ok ? 200 : 503,
    );
  } catch {
    return c.json({ ok: false, version }, 503);
  }
};

async function report({ db }: Deps, pull: PullStatus) {
  const now = pull.clock().getTime();
  const owedSince = Math.max(pull.lastPullAt?.getTime() ?? 0, pull.since.getTime());
  const warnings: string[] = [];
  // None of the latest mail came with a word on its sender: the receiving server's header is not
  // being read. One odd mail, which anyone can send, says nothing of that.
  const { rows } = await sql<{ silent: boolean | null }>`
    select bool_and(spf = 'unknown' and dkim = 'unknown' and dmarc = 'unknown') as silent
    from (select spf, dkim, dmarc from messages
          where owner_id = (select id from users where role = 'owner')
            and not imported and direction = 'in'
          order by received_at desc limit 5) latest
  `.execute(db);
  if (rows[0]?.silent) warnings.push('arriving mail carries no sender verdicts');
  if (pull.oldestPending && now - pull.oldestPending.getTime() > OVERDUE_MS) {
    warnings.push('mail is waiting that cannot be taken in');
  }
  if (pull.workerVersion && Number(pull.workerVersion) < Number(WORKER_VERSION)) {
    warnings.push('the mail worker is older than this app expects');
  }
  return {
    ok: now - owedSince <= OVERDUE_MS,
    lastPullAt: pull.lastPullAt?.toISOString() ?? null,
    oldestPendingSeconds: pull.oldestPending
      ? Math.max(0, Math.round((now - pull.oldestPending.getTime()) / 1000))
      : null,
    workerVersion: pull.workerVersion,
    warnings,
  };
}
