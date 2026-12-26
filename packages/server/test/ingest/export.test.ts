/** All mail out as mbox files, and into an empty app again as it was. */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { exportMail } from '../../src/cli/export.ts';
import { importMail } from '../../src/cli/import.ts';
import { createDb } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import type { IndexDeps } from '../../src/ingest/index-message.ts';
import { addAddress } from '../../src/mail/addresses.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { testDatabase } from '../database.ts';

let directory: string;
const closing: (() => Promise<unknown>)[] = [];

/** An app with nothing in it, its owner at me@example.org. */
async function app(name: string) {
  const database = await testDatabase();
  const db = createDb(database.url);
  await migrate(db);
  const logged: string[] = [];
  const deps: IndexDeps = {
    db,
    blobs: fsBlobStore(join(directory, name)),
    reader: createMailReader(),
    log: { info: (m) => void logged.push(m), error: (m) => void logged.push(m) },
  };
  closing.push(async () => {
    await deps.reader.close();
    await db.destroy();
    await database.drop();
  });
  const { id: owner } = await db
    .insertInto('users')
    .values({ name: 'Ann', role: 'owner' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await addAddress(db, owner, 'me@example.org', false);
  return { deps, owner, logged };
}

type App = Awaited<ReturnType<typeof app>>;

const mail = (subject: string, from = 'bo@example.com', body = 'Hello.') =>
  [
    `From: ${from}`,
    `To: ${from === 'me@example.org' ? 'bo@example.com' : 'me@example.org'}`,
    `Subject: ${subject}`,
    `Message-ID: <${subject.replaceAll(' ', '.')}@example.com>`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    body,
    '',
  ].join('\r\n');

/** Lines that read as the start of another message, quoted once, twice or not yet. */
const TRICKY = [
  'From the start.',
  '>From a quote.',
  '>>From two.',
  'From bo@example.com Tue Dec  1 09:00:00 2026',
  'Subject: not one',
  'สวัสดี From here',
].join('\r\n');

/** What an app holds of its mail, message by message. */
async function held({ deps }: App) {
  const rows = await deps.db
    .selectFrom('messages')
    .select(['id', 'subject', 'direction', 'received_at', 'blob'])
    .orderBy('subject')
    .execute();
  const labels = await deps.db
    .selectFrom('message_labels')
    .innerJoin('labels', 'labels.id', 'label_id')
    .select(['message_id', 'system', 'name'])
    .execute();
  return rows.map(({ id, ...row }) => ({
    ...row,
    labels: labels
      .filter((label) => label.message_id === id)
      .map((label) => label.system ?? label.name)
      .sort(),
  }));
}

let source: App;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'export-'));
  source = await app('source');
  const line = (day: number) => `From bo@example.com Tue Dec  ${day} 09:00:00 2026`;
  const folders: Record<string, string[]> = {
    Inbox: [mail('in the inbox', 'bo@example.com', TRICKY), mail('two folders')],
    Sent: [mail('sent by me', 'me@example.org')],
    Work: [mail('two folders'), mail('filed only')],
    'Trips/North': [mail('nested')],
    Spam: [mail('junked')],
    Bin: [mail('binned')],
    Archive: [mail('put away')],
  };
  let day = 1;
  for (const [folder, mails] of Object.entries(folders)) {
    const path = join(directory, 'in', `${folder}.mbox`);
    await mkdir(join(path, '..'), { recursive: true });
    const quoted = mails.map((one) => one.replace(/^(>*From )/gm, '>$1'));
    await writeFile(path, quoted.map((one) => `${line(day++)}\n${one}\n`).join(''));
  }
  expect(await importMail(source.deps, source.owner, join(directory, 'in'), {})).toBe(0);
});

afterAll(async () => {
  for (const close of closing) await close();
  await rm(directory, { recursive: true, force: true });
});

describe('export', () => {
  it('comes back into an empty app with every message, date and folder, byte for byte', async () => {
    const out = join(directory, 'out');
    expect(await exportMail(source.deps, source.owner, out)).toBe(0);
    expect((await readdir(out, { recursive: true })).sort()).toEqual([
      'Archive.mbox',
      'Bin.mbox',
      'Inbox.mbox',
      'Sent.mbox',
      'Spam.mbox',
      'Trips',
      'Trips/North.mbox',
      'Work.mbox',
    ]);
    const target = await app('target');
    expect(await importMail(target.deps, target.owner, out, {})).toBe(0);
    const before = await held(source);
    expect(before).toHaveLength(8);
    expect(before.find((one) => one.subject === 'two folders')?.labels).toEqual(['Work', 'inbox']);
    expect(await held(target)).toEqual(before);
  });

  it('keeps a label named as a folder of its own apart from that folder', async () => {
    const own = await app('named');
    const file = join(directory, 'named.mbox');
    await writeFile(file, `From bo@example.com Tue Dec  1 09:00:00 2026\n${mail('a label')}\n`);
    expect(await importMail(own.deps, own.owner, file, {})).toBe(0);
    const { id } = await own.deps.db.selectFrom('messages').select('id').executeTakeFirstOrThrow();
    // Labels he made himself may be named anything.
    for (const name of ['Inbox', 'Archive', 'old/Sent', '../up']) {
      const label = await own.deps.db
        .insertInto('labels')
        .values({ owner_id: own.owner, name })
        .returning('id')
        .executeTakeFirstOrThrow();
      await own.deps.db
        .insertInto('message_labels')
        .values({ message_id: id, label_id: label.id, owner_id: own.owner })
        .execute();
    }
    const out = join(directory, 'out-named');
    expect(await exportMail(own.deps, own.owner, out)).toBe(0);
    expect((await readdir(out, { recursive: true })).sort()).toEqual([
      'Archive (label).mbox',
      'Inbox (label).mbox',
      // Nothing leads out of the directory.
      '_.',
      '_./up.mbox',
      'named.mbox',
      'old',
      'old/Sent (label).mbox',
    ]);
  });

  it('leaves out what has not gone yet, and will not write into a directory in use', async () => {
    const { id } = await source.deps.db
      .selectFrom('messages')
      .select('id')
      .where('subject', '=', 'sent by me')
      .executeTakeFirstOrThrow();
    const { blob } = await source.deps.db
      .selectFrom('messages')
      .select('blob')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    await source.deps.db
      .insertInto('outbox')
      .values({
        owner_id: source.owner,
        draft_id: randomUUID(),
        draft_version: 1,
        message_id: id,
        blob,
        from_address: 'me@example.org',
        send_after: new Date(),
        next_at: new Date(),
      })
      .execute();
    const out = join(directory, 'out-waiting');
    expect(await exportMail(source.deps, source.owner, out)).toBe(0);
    expect(await readdir(out)).not.toContain('Sent.mbox');
    expect(await readFile(join(out, 'Inbox.mbox'), 'utf8')).toContain('>From the start.');
    expect(await exportMail(source.deps, source.owner, out)).toBe(1);
  });
});
