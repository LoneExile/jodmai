/**
 * `jodmai import`: takes in `.eml` and mbox files. It only ever adds, so it is safe to run
 * again, and it always says what became of every message it found. Interrupted and run
 * again, it ends as it would have uninterrupted.
 */
import { stat } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { hashOf } from '../blobs/index.ts';
import { acceptImport } from '../ingest/accept.ts';
import { fault, ownerAddresses } from '../ingest/derived.ts';
import { finishImport, identityOf, openImport } from '../ingest/imports.ts';
import { type IndexDeps, indexDelivery } from '../ingest/index-message.ts';
import { DRAFTS_FILE, takeDrafts } from '../ingest/kept-drafts.ts';
import { type Found, listMail, type MailSource, readMail } from '../ingest/sources.ts';
import { type ExportState, type Restored, readState, STATE_FILE } from '../ingest/state.ts';

export type ImportOptions = {
  label?: string;
  sent?: boolean;
  /** Stops after the message in hand, and reports as far as it came. */
  signal?: AbortSignal;
  /** How long to wait before trying again, one after the other. */
  pauses?: number[];
};

const isFile = (path: string) =>
  stat(path).then(
    (found) => found.isFile(),
    () => false,
  );

const PAUSES = [500, 2000, 8000];
/** This many messages in a row that cannot be taken in mean that something else is wrong. */
const GIVE_UP = 3;

/** Every message found is exactly one of the other four. */
type Counts = {
  found: number;
  stored: number;
  already: number;
  attention: number;
  unreadable: number;
};

const none = (): Counts => ({ found: 0, stored: 0, already: 0, attention: 0, unreadable: 0 });

const counted = (name: string, c: Counts) =>
  `${name}: ${c.found} found = ${c.stored} stored + ${c.already} already there + ` +
  `${c.attention} need attention + ${c.unreadable} unreadable`;

const quoted = (value: string) =>
  /^[\w./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

const commandFor = (path: string, { label, sent }: ImportOptions) =>
  `jodmai import ${quoted(path)}${label ? ` --label ${quoted(label)}` : ''}${sent ? ' --sent' : ''}`;

export async function importMail(
  deps: IndexDeps,
  ownerId: string,
  path: string,
  options: ImportOptions,
): Promise<number> {
  const { signal, pauses = PAUSES } = options;
  const files = new Map<string, Counts>();
  const problems: string[] = [];
  const doubts: string[] = [];
  /** Senders of Sent mail whose address is not listed, and how much of it there is. */
  const strangers = new Set<string>();
  let held = 0;
  let unsaved = 0;
  let stopped: string | null = null;
  /** What is said of each mail, when this is an export of this app. */
  let exported: ExportState | null = null;
  /** The mails of an export that nothing readable is said of. */
  const unstated = new Set<string>();
  /** What became of the drafts of an export. */
  let drafts: Awaited<ReturnType<typeof takeDrafts>> | undefined;
  const shown = (file: string) => relative(path, file) || basename(file);

  function report(item: Extract<Found, { kind: 'problem' }>) {
    problems.push(`no mail taken from ${shown(item.file)}: ${item.reason}`);
  }

  /** A brief fault of storage or database is waited out. */
  async function persist<T>(work: () => Promise<T>): Promise<T> {
    for (const pause of pauses) {
      try {
        return await work();
      } catch (error) {
        if (signal?.aborted) throw error;
        await sleep(pause, undefined, { signal }).catch(() => {});
      }
    }
    return work();
  }

  async function take(
    source: MailSource,
    importId: string,
    mine: (address: string) => boolean,
    count: Counts,
  ) {
    const found = exported?.of(source.raw);
    const restored: Restored | undefined = exported ? (found?.state ?? { lost: true }) : undefined;
    const raw = found?.raw ?? source.raw;
    const sent = found?.state.out ?? source.sent;
    if (exported && !found) unstated.add(hashOf(raw));
    // Sent mail from an address not on the list would look received, so it waits for that.
    if (sent) {
      const headers = await deps.reader.headers(raw).catch(() => null);
      const from = headers?.from?.address;
      if (from && !mine(from)) {
        strangers.add(from);
        held++;
        count.attention++;
        return;
      }
    }
    const { deliveryId, isNew } = await persist(() =>
      acceptImport(
        deps,
        ownerId,
        raw,
        { folder: source.folder, fromSent: sent, importId, restored },
        source.receivedAt,
      ),
    );
    const result = await persist(() => indexDelivery(deps, deliveryId));
    if (result.unreadable) count.unreadable++;
    else if (result.attention) count.attention++;
    else if (isNew) count.stored++;
    else count.already++;
  }

  try {
    const mine = await persist(() => ownerAddresses(deps.db, ownerId));
    const { files: listed, problems: unread, stateFile } = await listMail(path, options);
    for (const item of unread) if (item.kind === 'problem') report(item);
    if (stateFile) exported = await readState(stateFile);
    const identity = await identityOf(listed);
    const run = await persist(() => openImport(deps.db, ownerId, identity));
    let failures = 0;
    for await (const item of readMail(listed, run.started_at.getTime())) {
      if (signal?.aborted) break;
      if (item.kind === 'problem') {
        report(item);
        continue;
      }
      if (item.kind === 'doubt') {
        doubts.push(
          `${shown(item.file)}: message ${item.message} (line ${item.line}) may contain two mails`,
        );
        continue;
      }
      const count = files.get(item.file) ?? none();
      files.set(item.file, count);
      count.found++;
      try {
        await take(item, run.id, mine, count);
        failures = 0;
      } catch (error) {
        count.attention++;
        unsaved++;
        deps.log.error(
          `${shown(item.file)}: message ${count.found} could not be taken in: ${fault(error)}`,
        );
        if (++failures >= GIVE_UP) {
          stopped = `${GIVE_UP} messages in a row could not be taken in (${fault(error)})`;
          break;
        }
      }
    }
    // After the mail, so that a reply finds what it answers.
    const draftsFile = stateFile && join(dirname(stateFile), DRAFTS_FILE);
    if (draftsFile && !stopped && !signal?.aborted && (await isFile(draftsFile))) {
      drafts = await persist(() => takeDrafts(deps, ownerId, draftsFile));
    }
    if (!stopped && !signal?.aborted && held === 0 && unsaved === 0) {
      await persist(() => finishImport(deps.db, run.id));
    }
  } catch (error) {
    stopped = fault(error);
  }
  if (signal?.aborted) stopped = 'interrupted';

  const total = none();
  for (const [file, count] of files) {
    deps.log.info(counted(shown(file), count));
    for (const key of Object.keys(total) as (keyof Counts)[]) total[key] += count[key];
  }
  deps.log.info(counted('total', total));
  if (drafts) {
    deps.log.info(`drafts: ${drafts.brought} brought back, ${drafts.already} already there`);
    if (drafts.unsure > 0) {
      deps.log.info(
        `${drafts.unsure} of them were waiting to be sent, or may have been sent, when the ` +
          'export was made: look in Sent before you send one',
      );
    }
    if (drafts.unreadable > 0) {
      problems.push(`${drafts.unreadable} lines of ${DRAFTS_FILE} cannot be read`);
    }
  }
  if (total.found === 0 && !drafts?.brought && problems.length === 0 && !stopped) {
    problems.push(`no mail found under ${path}`);
  }
  if (exported) {
    // What an export says and this run did not use is as much to be told as what it lacks.
    if (exported.damaged > 0) {
      problems.push(`${exported.damaged} lines of ${STATE_FILE} cannot be read`);
    }
    if (unstated.size > 0) {
      problems.push(
        `${unstated.size} mails have no state that can be read in ${STATE_FILE}: they are in ` +
          'by the file they lie in, unread and marked unverified',
      );
    }
    const unseen = exported.unseen();
    if (unseen > 0 && !stopped) {
      problems.push(`${unseen} mails that ${STATE_FILE} names are not in the files`);
    }
  }
  for (const line of problems) deps.log.error(line);
  for (const line of doubts) deps.log.info(line);
  if (held > 0) {
    deps.log.error(
      `${held} of those needing attention are Sent mail from addresses that are not yours ` +
        `(${[...strangers].slice(0, 20).join(', ')}) and were left out: add each with ` +
        '"jodmai address add <address> --external", then run the import again',
    );
  }
  const again = commandFor(path, options);
  if (stopped) deps.log.error(`stopped early: ${stopped}. Continue with: ${again}`);
  else if (unsaved > 0) deps.log.error(`${unsaved} were not taken in. Try them with: ${again}`);

  const wrong = problems.length + held + unsaved + total.unreadable;
  return stopped || wrong > 0 ? 1 : 0;
}

/** As the command runs it: Ctrl-C stops after the message in hand, and reports. */
export async function importUntilInterrupted(
  deps: IndexDeps,
  ownerId: string,
  path: string,
  options: ImportOptions,
): Promise<number> {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  // Once: a second Ctrl-C ends the process at once.
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    return await importMail(deps, ownerId, path, { ...options, signal: stop.signal });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
