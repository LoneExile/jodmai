/**
 * The database stopped and started in the middle of an import: whatever the import could
 * not finish is finished by running it again, and the mailbox is as if nothing happened.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { importMail } from '../../src/cli/import.ts';
import { createDb } from '../../src/db/client.ts';
import type { IndexDeps } from '../../src/ingest/index-message.ts';
import { runIndexer } from '../../src/ingest/runner.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { testDatabase } from '../database.ts';
import { ownedMailbox, snapshot } from './snapshot.ts';

const MAILS = 150;
/**
 * Fixed, so that the address holds across the restart; below the ports the system hands to
 * outgoing connections (from 32768), so that none of them can be holding it.
 */
const PORT = 22_000 + (process.pid % 1000);

let server: StartedTestContainer;
let directory: string;
let files: string;

beforeAll(async () => {
  // A server of its own, keeping its data where a restart does not lose it.
  server = await new GenericContainer('postgres:18')
    .withEnvironment({ POSTGRES_PASSWORD: 'jodmai' })
    .withExposedPorts({ container: 5432, host: PORT })
    .withResourcesQuota({ memory: 0.25 })
    .withWaitStrategy(Wait.forSuccessfulCommand('pg_isready -q -h 127.0.0.1 -U postgres'))
    .start();
  directory = await mkdtemp(join(tmpdir(), 'restart-'));
  files = join(directory, 'Inbox.mbox');
  const mails = Array.from({ length: MAILS }, (_, i) =>
    [
      'From a@example.com Tue Dec  1 09:00:00 2026',
      `From: p${i % 7}@example.com`,
      'To: me@example.org',
      `Subject: ${i % 3 ? 'Re: ' : ''}mail ${i - (i % 3)}`,
      `Message-ID: <${i}@example.com>`,
      ...(i % 3 ? [`In-Reply-To: <${i - 1}@example.com>`] : []),
      '',
      `Body ${i}.`,
      '',
      '',
    ].join('\n'),
  );
  await writeFile(files, mails.join(''));
}, 300_000);

afterAll(async () => {
  // Undefined when it never started: its own error is the one to report.
  await server?.stop();
  await rm(directory, { recursive: true, force: true });
});

async function mailbox() {
  const admin = `postgres://postgres:jodmai@127.0.0.1:${PORT}/postgres`;
  const database = await testDatabase(admin);
  const owner = await ownedMailbox(database.url);
  const logged: string[] = [];
  const deps: IndexDeps = {
    db: createDb(database.url),
    blobs: fsBlobStore(await mkdtemp(join(directory, 'data-'))),
    reader: createMailReader(),
    log: { info: (m) => void logged.push(m), error: (m) => void logged.push(m) },
  };
  const close = async () => {
    await deps.reader.close();
    await deps.db.destroy();
  };
  return { deps, owner, logged, close };
}

const count = async (
  deps: IndexDeps,
  where: 'messages' | "deliveries where state <> 'indexed'",
) => {
  const { rows } = await sql<{
    n: number;
  }>`select count(*)::int as n from ${sql.raw(where)}`.execute(deps.db);
  return rows[0]?.n ?? 0;
};

describe('the database restarted in the middle of an import', () => {
  it('leaves nothing lost, doubled or different once the import is done', async () => {
    const clean = await mailbox();
    expect(await importMail(clean.deps, clean.owner, files, {})).toBe(0);
    const want = await snapshot(clean.deps);
    await clean.close();
    expect(want.messages).toHaveLength(MAILS);

    const hit = await mailbox();
    let done = false;
    const importing = importMail(hit.deps, hit.owner, files, { pauses: [250, 500, 1000, 2000] });
    void importing.then(() => {
      done = true;
    });
    await expect.poll(() => count(hit.deps, 'messages'), { interval: 20 }).toBeGreaterThan(10);
    await server.restart();
    // The outage fell inside the import, or this tests nothing.
    expect(done).toBe(false);
    const code = await importing;
    console.log(
      `import exit ${code} after the restart; ${hit.logged.filter((l) => l.includes('failed')).length} faults logged`,
    );
    if (code !== 0) {
      // It stopped early and said how to go on.
      expect(hit.logged.join('\n')).toContain('jodmai import');
      expect(await importMail(hit.deps, hit.owner, files, {})).toBe(0);
    }
    const stop = new AbortController();
    const running = runIndexer(hit.deps, stop.signal, { idleMs: 10, pauses: [50] });
    await expect
      .poll(() => count(hit.deps, "deliveries where state <> 'indexed'"), { timeout: 60_000 })
      .toBe(0);
    stop.abort();
    await running;
    expect(await snapshot(hit.deps)).toEqual(want);
    await hit.close();
  }, 300_000);
});
