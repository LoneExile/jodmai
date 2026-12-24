/**
 * The import killed outright at every step between storing a message's bytes and the
 * finished index, then the server started and the command run again: nothing is lost,
 * doubled or different.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { importMail } from '../../src/cli/import.ts';
import { createDb } from '../../src/db/client.ts';
import type { IndexDeps } from '../../src/ingest/index-message.ts';
import { runIndexer } from '../../src/ingest/runner.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { testDatabase } from '../database.ts';
import { ownedMailbox, snapshot, unlisted } from './snapshot.ts';

/** Processes at a time. */
const AT_ONCE = 3;
const child = fileURLToPath(new URL('./kill-child.ts', import.meta.url));

const mail = (from: string, to: string, subject: string, more: string[] = [], body = 'Hi.') =>
  [
    // Dated, so that two runs can be compared to the second.
    'Received: by mx.example; Tue, 01 Dec 2026 09:00:00 +0000',
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Message-ID: <${subject.replaceAll(' ', '.')}@example.com>`,
    ...more,
    '',
    body,
    '',
  ].join('\r\n');

let template: Awaited<ReturnType<typeof testDatabase>>;
let owner: string;
let directory: string;
let files: string;

beforeAll(async () => {
  template = await testDatabase();
  owner = await ownedMailbox(template.url);
  directory = await mkdtemp(join(tmpdir(), 'kill-'));
  files = join(directory, 'in');
  const put = async (name: string, content: string) => {
    await mkdir(join(files, name, '..'), { recursive: true });
    await writeFile(join(files, name), content);
  };
  // The same mail filed in several folders, so that a resumed run has labels still to add.
  const trip = mail('me@example.org', 'ann@example.com', 'Trip');
  const reply = mail(
    'ann@example.com',
    'me@example.org',
    'Re: Trip',
    ['In-Reply-To: <Trip@example.com>', 'Content-Type: multipart/mixed; boundary="b"'],
    '--b\r\n\r\nYes.\r\n--b\r\nContent-Disposition: attachment; filename="a.txt"\r\n\r\nx\r\n--b--',
  );
  await put('Sent/1.eml', trip);
  await put('Inbox/1.eml', trip);
  await put('Inbox/2.eml', reply);
  await put('Work/2.eml', reply);
  await put('Junk/3.eml', mail('x@evil.example', 'me@example.org', 'Win'));
});

afterAll(async () => {
  await template.drop();
  await rm(directory, { recursive: true, force: true });
});

/** A mailbox of its own, and the command run on it in a process killed at step `at`. */
async function trial(at: number) {
  const database = await testDatabase(undefined, template.name);
  const data = await mkdtemp(join(directory, 'data-'));
  const process_ = spawn(process.execPath, [child, database.url, data, files, owner, `${at}`]);
  let output = '';
  process_.stdout.on('data', (chunk) => {
    output += chunk;
  });
  process_.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const signal = await new Promise<NodeJS.Signals | null>((resolve) =>
    process_.on('exit', (_code, signal) => resolve(signal)),
  );
  const deps: IndexDeps = {
    db: createDb(database.url),
    blobs: fsBlobStore(data),
    reader: createMailReader(),
    log: { info: () => {}, error: () => {} },
  };
  const close = async () => {
    await deps.reader.close();
    await deps.db.destroy();
    await database.drop();
    await rm(data, { recursive: true, force: true });
  };
  return { deps, signal, output, close };
}

/** As a restarted server: indexes until nothing waits. */
async function restart(deps: IndexDeps) {
  const stop = new AbortController();
  const running = runIndexer(deps, stop.signal, { idleMs: 5, pauses: [5] });
  await expect
    .poll(async () => {
      const { rows } = await sql`select 1 from deliveries where state <> 'indexed'`.execute(
        deps.db,
      );
      return rows.length;
    })
    .toBe(0);
  stop.abort();
  await running;
}

describe('the import killed at any step', () => {
  it('loses, doubles and changes nothing', async () => {
    const clean = await trial(0);
    const steps = Number(/steps (\d+)/.exec(clean.output)?.[1]);
    const want = await snapshot(clean.deps);
    await clean.close();
    expect(want.messages.map((m) => [m.subject, m.direction, m.labels])).toEqual([
      ['Re: Trip', 'in', expect.stringContaining('Work')],
      ['Trip', 'out', 'inbox'],
      ['Win', 'in', 'junk'],
    ]);
    expect(steps).toBeGreaterThan(60);
    console.log(`killed at each of ${steps} steps`);

    let next = 1;
    const worker = async () => {
      for (let at = next++; at <= steps; at = next++) {
        const killed = await trial(at);
        try {
          expect(killed.signal, `step ${at}: ${killed.output.slice(-500)}`).toBe('SIGKILL');
          await restart(killed.deps);
          expect(await unlisted(killed.deps), `step ${at}: stored but not listed`).toBe(0);
          const again = await importMail(killed.deps, owner, files, { pauses: [] });
          expect(again, `step ${at}`).toBe(0);
          expect(await snapshot(killed.deps), `step ${at}`).toEqual(want);
        } finally {
          await killed.close();
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  }, 900_000);
});
