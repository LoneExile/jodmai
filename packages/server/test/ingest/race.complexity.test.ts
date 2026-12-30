/**
 * The real command and the real server on one database, both after the same deliveries:
 * every mail ends where it belongs and the command's numbers are right, whoever is quicker.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { createDb } from '../../src/db/client.ts';
import type { IndexDeps } from '../../src/ingest/index-message.ts';
import { testDatabase } from '../database.ts';
import { ownedMailbox, snapshot } from './snapshot.ts';

const MAILS = 500;
const ROUNDS = Number(process.env.RACE_ROUNDS || 20);
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const mail = (i: number) => {
  const mine = i >= 450;
  return [
    // Dated, so that two runs can be compared to the second.
    'Received: by mx.example; Tue, 01 Dec 2026 09:00:00 +0000',
    `From: ${mine ? 'me@example.org' : `p${i % 40}@example.com`}`,
    `To: ${mine ? `p${i % 40}@example.com` : 'me@example.org'}`,
    `Subject: ${i % 7 === 0 ? 'Re: ' : ''}mail ${i % 200}`,
    `Message-ID: <m${i}@example.com>`,
    'Date: Tue, 01 Dec 2026 09:00:00 +0000',
    '',
    `Number ${i}.`,
    '',
  ].join('\n');
};
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
/** Each mail is in one folder or two; Bin and Junk copies of some are elsewhere too. */
const FOLDERS: Record<string, number[]> = {
  Inbox: [...range(0, 300), ...range(450, 460)],
  Work: range(200, 400),
  Junk: range(350, 450),
  Sent: range(450, MAILS),
  Trash: range(440, 450),
};
const FOUND = Object.values(FOLDERS).reduce((sum, mails) => sum + mails.length, 0);

type Box = { url: string; data: string; drop: () => Promise<void> };
let directory: string;
let files: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'race-'));
  files = join(directory, 'in');
  await mkdir(files);
  for (const [folder, mails] of Object.entries(FOLDERS)) {
    const mbox = mails.map((i) => `From a@example.com Tue Dec  1 09:00:00 2026\n${mail(i)}\n`);
    await writeFile(join(files, `${folder}.mbox`), mbox.join(''));
  }
});
afterAll(() => rm(directory, { recursive: true, force: true }));

async function box(): Promise<Box> {
  const database = await testDatabase();
  await ownedMailbox(database.url);
  return { ...database, data: await mkdtemp(join(directory, 'data-')) };
}

/** A process as it is run for real, with what the test adds loaded ahead of it. */
function start(script: string, args: string[], { url, data }: Box, extra: Record<string, string>) {
  const child = spawn(process.execPath, ['--import', here('./slow.ts'), here(script), ...args], {
    env: {
      ...process.env,
      APP_URL: 'http://localhost:3000',
      APP_KEY: randomBytes(32).toString('base64'),
      DATABASE_URL: url,
      DATA_DIR: data,
      ...extra,
    },
  });
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  child.stderr.on('data', (chunk) => {
    out += chunk;
  });
  const ended = once(child, 'close').then(([code]) => code as number | null);
  return { child, ended, out: () => out };
}

const taken = (out: string) => Number(/^taken (\d+)$/m.exec(out)?.[1]);

async function stateOf({ url, data }: Box) {
  const db = createDb(url);
  try {
    return await snapshot({ db, blobs: fsBlobStore(data) } as IndexDeps);
  } finally {
    await db.destroy();
  }
}

/** The server goes on until nothing waits for it. */
async function settled({ url }: Box, server: ChildProcess) {
  const db = createDb(url);
  try {
    await expect
      .poll(
        async () => {
          expect(server.exitCode).toBeNull();
          const { rows } = await sql<{ n: number }>`
            select count(*)::int as n from deliveries where state <> 'indexed'
          `.execute(db);
          return rows[0]?.n;
        },
        { timeout: 120_000, interval: 200 },
      )
      .toBe(0);
  } finally {
    await db.destroy();
  }
}

describe('the command and the server at once', () => {
  let want: Awaited<ReturnType<typeof stateOf>>;

  beforeAll(async () => {
    const alone = await box();
    const command = start('../../src/cli.ts', ['import', files], alone, {});
    expect(await command.ended, command.out()).toBe(0);
    want = await stateOf(alone);
    expect(want.messages).toHaveLength(MAILS);
    await alone.drop();
  }, 300_000);

  it.each([
    ['', {}],
    [', with a server retry in between', { FAIL_LABELS_EVERY: '23' }],
  ] as [string, Record<string, string>][])(
    'comes out the same every time%s',
    async (_, faults) => {
      let serverTook = 0;
      let retried = 0;
      for (let round = 0; round < ROUNDS; round++) {
        // The delay is on one side, then on the other.
        const slow = { SLOW_QUERIES: '1' };
        const mailbox = await box();
        const port = String(3400 + round);
        const server = start('../../src/main.ts', [], mailbox, {
          PORT: port,
          EAGER: '1',
          ...faults,
          ...(round % 2 === 1 ? slow : {}),
        });
        try {
          await expect.poll(server.out, { timeout: 30_000 }).toContain('listening on');
          const command = start(
            '../../src/cli.ts',
            ['import', files],
            mailbox,
            round % 2 === 0 ? slow : {},
          );
          expect(await command.ended, command.out()).toBe(0);
          expect(command.out(), `round ${round}`).toContain(
            `total: ${FOUND} found = ${MAILS} stored + ${FOUND - MAILS} already there + ` +
              '0 need attention + 0 unreadable',
          );
          await settled(mailbox, server.child);
        } finally {
          server.child.kill('SIGTERM');
          await server.ended;
        }
        serverTook += taken(server.out());
        expect(await stateOf(mailbox), `round ${round}`).toEqual(want);
        if (/indexing delivery .* failed/.test(server.out())) retried++;
        await mailbox.drop();
      }
      // Otherwise nothing was tested.
      expect(serverTook).toBeGreaterThan(ROUNDS * 10);
      // Only the rounds that hold the command back give the server enough to be sure of a retry:
      // half of them. In the others it may take too few mails for one.
      if (faults.FAIL_LABELS_EVERY) expect(retried).toBeGreaterThanOrEqual(ROUNDS / 2);
    },
    ROUNDS * 180_000,
  );
});
