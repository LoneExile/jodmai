import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Inbound } from '@jodmai/providers/types';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { importMail } from '../../src/cli/import.ts';
import { reindexMail } from '../../src/cli/reindex.ts';
import { createDb } from '../../src/db/client.ts';
import { acceptInbound } from '../../src/ingest/accept.ts';
import { rebuild } from '../../src/ingest/derived.ts';
import { type IndexDeps, indexDelivery } from '../../src/ingest/index-message.ts';
import { runIndexer } from '../../src/ingest/runner.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { testDatabase } from '../database.ts';
import { ownedMailbox, snapshot } from './snapshot.ts';

const reader = createMailReader();
afterAll(() => reader.close());

let deps: IndexDeps;
let drop: () => Promise<void>;
let url: string;
let directory: string;
let owner: string;

beforeEach(async () => {
  const database = await testDatabase();
  drop = database.drop;
  url = database.url;
  owner = await ownedMailbox(url);
  directory = await mkdtemp(join(tmpdir(), 'rebuild-'));
  deps = {
    db: createDb(url),
    blobs: fsBlobStore(join(directory, 'data')),
    reader,
    log: { info: () => {}, error: () => {} },
  };
});
afterEach(async () => {
  await deps.db.destroy();
  await drop();
  await rm(directory, { recursive: true, force: true });
});

const eml = (subject: string, more: string[] = [], body = 'The words of the mail.') =>
  [
    ...more,
    'From: bo@example.com',
    'To: me@example.org',
    `Subject: ${subject}`,
    `Message-ID: <${subject.replaceAll(' ', '.')}@example.com>`,
    'Date: Tue, 01 Dec 2026 09:00:00 +0000',
    '',
    body,
    '',
  ].join('\r\n');
const inbound = (key: string, text: string): Inbound => ({
  key,
  from: 'bo@example.com',
  to: 'me@example.org',
  receivedAt: new Date('2026-12-02T00:00:00Z'),
  auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
  raw: async () => new TextEncoder().encode(text),
});
const offer = async (key: string, text: string) =>
  (await acceptInbound(deps, owner, inbound(key, text))).deliveryId;

async function put(folder: string, ...mails: string[]) {
  await mkdir(join(directory, 'in'), { recursive: true });
  const content = mails
    .map((mail) => `From x@example.com Tue Dec  1 09:00:00 2026\n${mail.replaceAll('\r', '')}\n`)
    .join('');
  await writeFile(join(directory, 'in', `${folder}.mbox`), content);
}

/** A reader that fails once, at the n-th reading asked of it. */
function dying(n: number): IndexDeps {
  let calls = 0;
  const parse: typeof reader.parse = async (raw, trusted) => {
    if (++calls === n) throw new Error('the mail reader stopped');
    return reader.parse(raw, trusted);
  };
  return { ...deps, reader: { ...reader, parse } };
}

const messages = () =>
  deps.db
    .selectFrom('messages')
    .select(['subject', 'body_text', 'derived', 'unreadable'])
    .orderBy('subject')
    .execute();
const whole = (subject: string) => ({
  subject,
  body_text: expect.stringContaining('The words of the mail.'),
  derived: 'done',
  unreadable: false,
});

describe('a passing fault while a message is read', () => {
  it('is put right when the delivery is tried again', async () => {
    const id = await offer('one', eml('one copy'));
    expect(await indexDelivery(dying(1), id)).toMatchObject({ unreadable: true });
    expect(await indexDelivery(deps, id)).toMatchObject({ unreadable: false });
    expect(await messages()).toEqual([whole('one copy')]);
  });

  it('never leaves the message empty when a second copy arrives', async () => {
    const one = await offer('one', eml('two aliases'));
    const two = await offer('two', eml('two aliases'));
    await indexDelivery(dying(1), one);
    // The second copy reads well: it finishes what the first could not.
    expect(await indexDelivery(deps, two)).toMatchObject({ unreadable: false });
    await indexDelivery(deps, one);
    expect(await messages()).toEqual([whole('two aliases')]);
  });

  it('is put right during an import of two folders', async () => {
    await put('Inbox', eml('two folders'));
    await put('Work', eml('two folders'));
    // The first reading takes the message in; the second indexes the inbox copy.
    await importMail(dying(2), owner, join(directory, 'in'), {});
    expect(await messages()).toEqual([whole('two folders')]);
  });

  it('is not marked done by a copy that cannot read it either', async () => {
    const one = await offer('one', eml('both fail'));
    const two = await offer('two', eml('both fail'));
    await indexDelivery(dying(1), one);
    expect(await indexDelivery(dying(1), two)).toMatchObject({ unreadable: true });
    expect(await messages()).toMatchObject([{ derived: 'attention', unreadable: true }]);
  });

  it('does not take away words that were once read', async () => {
    const id = await offer('one', eml('once read'));
    await indexDelivery(deps, id);
    const { id: message } = await deps.db
      .selectFrom('messages')
      .select('id')
      .executeTakeFirstOrThrow();
    expect(await rebuild(dying(1), message)).toBe('attention');
    expect(await messages()).toMatchObject([
      { body_text: expect.stringContaining('words'), derived: 'attention', unreadable: false },
    ]);
  });
});

describe('a new version', () => {
  it('makes anew what an earlier one made, when the server starts', async () => {
    await indexDelivery(deps, await offer('one', eml('from before')));
    await deps.db.updateTable('messages').set({ index_version: 0, body_text: 'old' }).execute();
    const stop = new AbortController();
    const running = runIndexer(deps, stop.signal, { idleMs: 10 });
    await expect.poll(messages).toEqual([whole('from before')]);
    stop.abort();
    await running;
  });
});

/** Everything that can be made again from the stored mail, gone. */
async function throwAway() {
  await sql`delete from message_citations`.execute(deps.db);
  await sql`delete from message_participants`.execute(deps.db);
  await sql`delete from attachments`.execute(deps.db);
  await sql`update messages set parent_id = null`.execute(deps.db);
  // Each in a conversation of its own again.
  await sql`
    do $$ declare m record; t uuid; begin
      for m in select id, owner_id, received_at from messages loop
        insert into threads (owner_id, subject_norm, participant_key, last_at)
          values (m.owner_id, '', '', m.received_at) returning id into t;
        update messages set thread_id = t where id = m.id;
      end loop;
      delete from threads where not exists (select 1 from messages where thread_id = threads.id);
    end $$
  `.execute(deps.db);
  await sql`
    update messages set direction = 'in', message_id = null, in_reply_to = '{}', refs = '{}',
      from_addr = null, from_key = null, mine = false, from_name = null, subject = '', topic = '',
      sent_at = null, date_text = null, body_text = '', preview = '', quote_start = null,
      signature_start = null, has_html = false, has_layout = false, html = null,
      too_complex = false, list_id = null,
      list_post = null, list_unsubscribe = false, precedence = null, auto_submitted = null,
      spf = 'unknown', dkim = 'unknown', dmarc = 'unknown', spf_domain = null, dkim_domains = '{}',
      verified = false, newcomer = false, automated = false, open = false, unreadable = true,
      derived = 'waiting', index_version = 0
  `.execute(deps.db);
}

describe('jodmai reindex', () => {
  /** The whole corpus, a conversation with an answer of the owner's, and his own marks. */
  async function fill() {
    const corpus = fileURLToPath(new URL('../../../../test/corpus/', import.meta.url));
    const files = (await readdir(corpus)).filter((name) => name.endsWith('.eml'));
    await mkdir(join(directory, 'in'), { recursive: true });
    for (const name of files) {
      await writeFile(join(directory, 'in', name), await readFile(join(corpus, name)));
    }
    await put('Talk', eml('plan'), eml('Re: plan', ['In-Reply-To: <plan@example.com>']));
    await put(
      'Sent',
      eml('Re: plan', ['In-Reply-To: <plan@example.com>'])
        .replace('From: bo@', 'From: me@')
        .replace('me@example.org', 'bo@example.com')
        .replace('me@example.com', 'me@example.org')
        .replace('Re:.plan@', 'mine@'),
    );
    await importMail(deps, owner, join(directory, 'in'), {});
    await sql`update messages set starred = true where subject = 'plan'`.execute(deps.db);
    await sql`update messages set seen = false where subject = 'Re: plan'`.execute(deps.db);
  }
  const state = async () => ({
    ...(await snapshot(deps)),
    parts: (
      await deps.db.selectFrom('attachments').select(['id', 'part_id']).orderBy('id').execute()
    ).length,
  });

  it('makes the same mailbox again from the stored mail, keeping the owner’s marks', async () => {
    await fill();
    const want = await state();
    expect(want.messages.length).toBeGreaterThan(30);
    expect(want.messages.some((m) => m.direction === 'out')).toBe(true);
    await throwAway();
    expect(await state()).not.toEqual(want);
    await reindexMail(deps, owner, null);
    expect(await state()).toEqual(want);
    // And once more over what is whole changes nothing, not even a part's id.
    const ids = () => deps.db.selectFrom('attachments').select('id').orderBy('id').execute();
    const before = await ids();
    await reindexMail(deps, owner, null);
    expect(await ids()).toEqual(before);
    expect(await state()).toEqual(want);
  }, 120_000);

  it('makes one message anew, and says when there is no such message', async () => {
    await indexDelivery(deps, await offer('one', eml('alone')));
    const { id } = await deps.db.selectFrom('messages').select('id').executeTakeFirstOrThrow();
    await deps.db.updateTable('messages').set({ body_text: '' }).execute();
    const run = async (...args: string[]) => {
      const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
      const env = {
        PATH: process.env.PATH,
        APP_URL: 'http://localhost:3000',
        APP_KEY: Buffer.alloc(32, 1).toString('base64'),
        DATABASE_URL: url,
        DATA_DIR: join(directory, 'data'),
      };
      try {
        const done = await promisify(execFile)(process.execPath, [cli, 'reindex', ...args], {
          env,
        });
        return { code: 0, out: `${done.stdout}${done.stderr}` };
      } catch (error) {
        const failed = error as { code: number; stdout: string; stderr: string };
        return { code: failed.code, out: `${failed.stdout}${failed.stderr}` };
      }
    };
    expect(await run(id)).toMatchObject({ code: 0, out: expect.stringContaining('1 done') });
    expect(await messages()).toEqual([whole('alone')]);
    expect(await run('00000000-0000-4000-8000-000000000000')).toMatchObject({ code: 1 });
    expect(await run('nonsense')).toMatchObject({ code: 1 });
    expect(await run()).toMatchObject({ code: 0, out: expect.stringContaining('reindexed 1') });
  }, 60_000);
});
